import { expect, test, type Locator } from '@playwright/test'

// This flow writes orders, routes, payments and stock to the seeded, isolated QA stack.
test.skip(process.env.SALON_X_QA !== '1', 'Только изолированный стенд Salon-X QA')

const api = process.env.VITE_API_BASE_URL
const password = process.env.SEED_PASSWORD ?? 'Password123!'
type Login = { access_token: string; user: { id: string } }
type Identified = { id: string }
type List<T> = { items: T[] }
type Membership = {
  organization: Identified & { type: string }
  roles: string[]
  branches: (Identified & { pickup_enabled: boolean; city: string })[]
}
type Representative = Identified & { user_id: string; email: string; active: boolean; city: string }
type Route = Identified & { stops: (Identified & { status: string })[] }
type RequestOptions = { method?: string; body?: object; status?: number; key?: string }

async function call<T = unknown>(token: string, path: string, options: RequestOptions = {}): Promise<T> {
  const { body, method = body ? 'POST' : 'GET', status = 200, key } = options
  const response = await fetch(api + path, {
    method,
    redirect: 'error',
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && { 'Content-Type': 'application/json' }),
      ...(key && { 'Idempotency-Key': key }),
    },
    body: body && JSON.stringify(body),
  })
  expect(response.status, method + ' ' + path).toBe(status)
  return response.json()
}

function login(email: string) {
  return call<Login>('', '/v1/auth/login', { body: { email, password } })
}

async function openRow(section: Locator, row: Locator) {
  const expand = section.getByRole('button', { name: /Показать ещё/ })
  await expect(row.or(expand).first()).toBeVisible()
  if (!(await row.isVisible())) await expand.click()
  await row.click()
}

test('Представитель — задача, маршрут, частичная доставка, оплата и остатки', async ({ page, baseURL }) => {
  expect(baseURL).toBe('http://127.0.0.1:15173')
  expect(api).toBe('http://127.0.0.1:18090')
  page.setDefaultTimeout(20000)
  const supplier = (await login('supplier1@demo.local')).access_token
  const salon = (await login('master1@demo.local')).access_token
  const client = await login('client4@demo.local')
  const otherRep = (await login('rep2@demo.local')).access_token
  const memberships = (token: string) => call<List<Membership>>(token, '/v1/organizations/mine')
  const vendor = (await memberships(supplier)).items.find(m => m.organization.type === 'supplier' && m.roles.includes('owner'))
  expect(vendor).toBeDefined()
  const orgId = vendor!.organization.id
  const org = '/v1/organizations/' + orgId
  const reps = await call<List<Representative>>(supplier, org + '/representatives')
  const assigned = reps.items.find(rep => rep.active && rep.email === 'rep1@demo.local')
  expect(assigned).toBeDefined()
  const branch = (await memberships(salon)).items.flatMap(m => m.branches)
    .find(b => b.pickup_enabled && b.city === assigned!.city)
  expect(branch).toBeDefined()
  const locations = await call<List<Identified & { kind: string }>>(supplier, '/v1/commerce/locations?organization_id=' + orgId)
  const warehouse = locations.items.find(loc => loc.kind === 'supplier')
  expect(warehouse).toBeDefined()
  const shop = '/v1/commerce/shop'
  const debt = () => call<{ balance_minor: number }>(supplier,
    shop + '/debt?organization_id=' + orgId + '&client_user_id=' + client.user.id).then(result => result.balance_minor)
  const originalBalance = await debt()
  // Never clear or check out another test's cart.
  expect((await call<List<unknown>>(client.access_token, shop + '/cart')).items).toHaveLength(0)

  const sku = 'QA-REP-' + Date.now()
  const name = 'Краситель ' + sku
  const price = 10025
  const product = await call<Identified>(supplier, '/v1/commerce/products', {
    status: 201,
    body: { organization_id: orgId, brand: 'QA', name, sku, unit: 'pcs', price_minor: price, published: true, for_sale: true, audience: 'all' },
  })
  const checkStock = async (onHand: number, reserved: number) => {
    const stock = await call<List<{ product_id: string }>>(supplier, '/v1/commerce/stock?location_id=' + warehouse!.id)
    expect(stock.items.find(row => row.product_id === product.id)).toMatchObject({
      qty_on_hand: onHand, qty_reserved: reserved, available: onHand - reserved,
    })
  }
  const receive = () => call<Identified>(supplier, '/v1/commerce/stock/movements', {
    status: 201, key: sku + '-receipt',
    body: { location_id: warehouse!.id, product_id: product.id, kind: 'receipt', qty: 5, reason: sku },
  })
  const movement = await receive()
  expect((await receive()).id).toBe(movement.id)
  await checkStock(5, 0)
  await call(client.access_token, shop + '/cart/items', { method: 'PUT', body: { product_id: product.id, qty: 3 } })
  const result = await call<{ orders: Identified[] }>(client.access_token, shop + '/checkout', {
    status: 201, key: sku + '-checkout',
    body: { delivery_address: sku, pickup_branch_id: branch!.id, payment_method: 'cash', confirm_price_changes: true },
  })
  expect(result.orders).toHaveLength(1)
  const order = result.orders[0]
  expect(order).toMatchObject({ total_minor: 3 * price, status: 'submitted' })
  await checkStock(5, 3)

  const transition = shop + '/supplier/orders/' + order.id + '/transition'
  for (const status of ['confirmed', 'picking']) await call(supplier, transition, { body: { status } })
  await call(supplier, transition, { body: { status: 'in_delivery', rep_user_id: assigned!.user_id } })
  const title = 'Проверить поставку ' + sku
  const task = await call<Identified>(supplier, org + '/tasks', {
    status: 201,
    body: {
      representative_id: assigned!.id, title, kind: 'delivery_support', branch_id: branch!.id,
      priority: 'high', due_at: new Date(Date.now() + 86400000).toISOString(),
    },
  })
  const route = await call<Identified>(supplier, org + '/routes/recommend', {
    status: 201,
    body: {
      representative_id: assigned!.id, date: new Date().toISOString().slice(0, 10), origin_lat: 56.01, origin_lng: 92.8,
      stops: [{ kind: 'delivery', branch_id: branch!.id, latitude: 56.02, longitude: 92.82, priority: 'high' }],
    },
  })
  const routes = await call<List<Route>>(supplier, org + '/routes')
  const stops = routes.items.find(item => item.id === route.id)?.stops
  expect(stops).toHaveLength(1)
  const stop = stops![0]
  const taskPath = '/v1/tasks/' + task.id + '/status'
  const stopPath = org + '/routes/stops/' + stop.id + '/status'
  const deliveries = '/v1/commerce/rep/deliveries'
  const complete = deliveries + '/' + order.id + '/complete'
  const handoff = {
    items: [{ product_id: product.id, qty_delivered: 2 }],
    payment_received: true, amount_collected_minor: price, note: sku,
  }
  const foreign = await call<List<Identified>>(otherRep, deliveries + '?organization_id=' + orgId)
  expect(foreign.items.map(item => item.id)).not.toContain(order.id)
  await call(otherRep, taskPath, { body: { status: 'done' }, status: 403 })
  await call(otherRep, stopPath, { body: { status: 'done' }, status: 403 })
  await call(otherRep, complete, { body: handoff, status: 403 })
  await checkStock(5, 3)

  // The production image proxies /v1 at its own origin. Vite can use the gateway directly.
  const posted = (path: string) => page.waitForResponse(r => r.request().method() === 'POST'
    && (r.url() === api + path || r.url() === baseURL + path), { timeout: 20000 })
  await page.goto('/login')
  // Start the UI flow with the production service worker controlling the page.
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  await page.getByLabel('Email').fill(assigned!.email)
  await page.getByLabel('Пароль').fill(password)
  const loginResponse = posted('/v1/auth/login')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  const rep = await (await loginResponse).json() as Login
  expect(rep.user.id).toBe(assigned!.user_id)
  await expect(page.getByRole('heading', { name: 'Торговый представитель' })).toBeVisible({ timeout: 20000 })
  const dismiss = page.getByTestId('email-verify-prompt-dismiss')
  await page.addLocatorHandler(dismiss, () => dismiss.click())
  const dialog = page.getByRole('dialog')
  const tasks = page.locator('section[aria-labelledby="rep-tasks"]')
  await openRow(tasks, tasks.getByRole('button', { name: new RegExp(title) }))
  await dialog.getByRole('button', { name: 'Начать задачу' }).click()
  await expect(dialog.getByText('В работе')).toBeVisible()
  await dialog.getByLabel('Комментарий к задаче').fill(sku)
  await dialog.getByRole('button', { name: 'Завершить задачу' }).click()
  await expect(dialog.getByText('Выполнена')).toBeVisible()
  await expect(dialog.getByText('Статус задачи обновлён')).toBeVisible()
  await dialog.getByRole('button', { name: 'Закрыть' }).click()
  await call(rep.access_token, taskPath, { body: { status: 'done' }, status: 409 })

  await tasks.getByText(/Остановки маршрута/).click()
  await tasks.getByTestId('rep-stop-' + stop.id).click()
  await dialog.getByRole('button', { name: 'Начать', exact: true }).click()
  await dialog.getByRole('button', { name: 'На месте' }).click()
  await expect(dialog.getByText('На месте', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Выполнено' }).click()
  await expect(dialog).toHaveCount(0)
  await call(rep.access_token, stopPath, { body: { status: 'done' }, status: 409 })

  const orders = page.locator('section[aria-labelledby="rep-deliveries"]')
  await openRow(orders, orders.getByTestId('rep-delivery-' + order.id))
  await dialog.getByLabel('Передать часть заказа').check()
  await dialog.getByLabel('Передано — ' + name).fill('2')
  await dialog.getByLabel('Комментарий к доставке').fill(sku)
  await dialog.getByLabel('Оплата получена').check()
  const amount = dialog.getByLabel('Получено, ₽')
  const confirm = dialog.getByRole('button', { name: 'Подтвердить доставку' })
  await amount.fill('200,51')
  await expect(confirm).toBeDisabled()
  await amount.fill('100,25')
  await expect(dialog.getByText(/Осталось получить 100,25/)).toBeVisible()
  const completion = posted(complete)
  await confirm.click()
  const delivered = await completion
  expect(delivered.status()).toBe(200)
  expect(delivered.request().postDataJSON()).toEqual(handoff)
  const partial = { payment_status: 'partially_paid', amount_collected_minor: price, total_minor: 2 * price }
  const items = [{ product_id: product.id, qty: 3, qty_delivered: 2 }]
  expect(await delivered.json()).toMatchObject({ status: 'delivered', ...partial, items })
  await expect(orders.getByText('Доставка подтверждена')).toBeVisible()
  await call(rep.access_token, complete, { body: handoff, status: 409 })
  await checkStock(3, 0)
  expect(await debt()).toBe(originalBalance + price)

  await page.getByTestId('rep-warehouse-link').click()
  await expect(page.getByRole('heading', { name: 'Склад', exact: true })).toBeVisible()
  await page.locator('#warehouse-search').fill(sku)
  const card = page.locator('#warehouse-stock').getByRole('article').filter({ hasText: name })
  await expect(card).toContainText('доступно 3 · резерв 0')

  const pickup = shop + '/pickup/orders/' + order.id
  expect(await call(salon, pickup + '/accept', { method: 'POST' })).toMatchObject({ status: 'ready_for_pickup', ...partial })
  await call(salon, pickup + '/accept', { method: 'POST', status: 409 })
  const payment = { payment_received: true }
  await call(salon, pickup + '/handover', { body: payment })
  await call(salon, pickup + '/handover', { body: payment, status: 409 })
  const final = await call<{ status_history: { to_status: string }[] }>(client.access_token, shop + '/orders/' + order.id)
  expect(final).toMatchObject({
    status: 'received', payment_status: 'paid', total_minor: 2 * price, amount_collected_minor: 2 * price, items,
  })
  for (const status of ['delivered', 'ready_for_pickup', 'received']) {
    expect(final.status_history.filter(event => event.to_status === status)).toHaveLength(1)
  }
  expect(await debt()).toBe(originalBalance)
  await checkStock(3, 0)
})
