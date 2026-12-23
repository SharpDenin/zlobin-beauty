import { test, expect, type Page } from './helpers/mobile-app'

const supplier = { id: 'supplier', type: 'supplier', name: 'Поставщик' }
const salon = { id: 'salon', type: 'salon', name: 'Салон' }
const product = {
  id: 'dye', organization_id: supplier.id, brand: 'EPICA', name: 'ColorShade 7.1',
  published: true, for_sale: true, price_minor: 75000, unit: 'pcs', volume_label: '100 мл',
}
const branch = { id: 'branch', name: 'Студия Линия', city: 'Красноярск', address_line: 'Лесная, 4', phone: '' }

async function setup(page: Page, role: 'master' | 'supplier_rep', solo = false) {
  const user = { id: 'user', email: 'mobile@example.test', display_name: 'Тест', roles: [role], status: 'active', email_verified: true }
  const token = `mock.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture`
  await page.addInitScript(({ user, token }) => {
    localStorage.setItem('zb.auth', JSON.stringify({ accessToken: token, refreshToken: token, user }))
  }, { user, token })
  const writes: { path: string; body: Record<string, unknown> }[] = []
  const task = { id: 'task', title: 'Сверить остатки', branch_id: branch.id, status: 'open' }
  const stop = { id: 'stop', kind: 'salon_visit', sort_order: 0, salon_name: 'Салон на Лесной', status: 'pending' }
  const order = {
    id: 'delivery', order_number: 'SX-001', pickup_branch_id: branch.id, status: 'in_delivery',
    delivery_address: branch.address_line, payment_method: 'cash', total_minor: 132050,
    items: [{ product_id: 'p1', product_name: 'Маска', qty: 2, price_minor: 66025 }],
  }
  const buyer = { organization: salon, roles: ['master'], branches: [branch] }
  const seller = { organization: supplier, roles: ['rep'], branches: [] }
  let shopWrites = 0
  await page.route(/\/v1\//, async (route) => {
    const req = route.request()
    const { pathname: path, searchParams } = new URL(req.url())
    let json: unknown = { items: [] }
    if (path === '/v1/auth/me') json = user
    else if (path === '/v1/me/master' && role === 'master') json = { master: { id: 'profile', user_id: user.id, work_type: 'private_practice' }, services: [] }
    else if (path === '/v1/organizations/mine') json = { items: solo ? [] : role === 'master'
      ? [{ ...buyer, organization: { ...salon, id: 'other', name: 'Другой салон' } }, buyer] : [seller] }
    else if (path === '/v1/me/representative') json = { id: 'rep', organization_id: supplier.id, salon_branch_ids: [branch.id] }
    else if (path === '/v1/branches/branch') json = branch
    else if (path === '/v1/organizations/supplier/tasks') json = { items: [task] }
    else if (path === '/v1/organizations/supplier/routes') json = { items: [{ id: 'r', planned_date: '2030-07-01', stops: [stop] }] }
    else if (path === '/v1/commerce/rep/deliveries') json = { items: [order] }
    else if (path === '/v1/me/inventory') {
      expect(searchParams.get('organization_id')).toBe(solo ? user.id : salon.id)
      json = { location: { id: 'personal', kind: 'master', owner_user_id: user.id },
        items: [{ product_id: product.id, product_name: product.name, available: 0, qty_on_hand: 0, status: 'out', unit: product.unit }] }
    } else if (path === '/v1/suppliers') json = { items: [supplier] }
    else if (path === '/v1/commerce/products/dye') json = product
    else if (path === '/v1/commerce/products') json = { items: [product] }
    else if (path === '/v1/commerce/locations') json = { items: [{ id: 'stock', kind: 'supplier', name: 'Основной склад' }] }
    else if (path === '/v1/commerce/stock') json = { items: [{ product_id: product.id, product_name: product.name, available: 2, status: 'sufficient' }] }
    else if (req.method() === 'POST' && ['/v1/tasks/task/status', '/v1/organizations/supplier/routes/stops/stop/status',
      '/v1/commerce/rep/deliveries/delivery/complete', '/v1/commerce/supplier-orders'].includes(path)) {
      const body = req.postDataJSON()
      writes.push({ path, body })
      if (path === '/v1/tasks/task/status') json = Object.assign(task, { status: body.status })
      else if (path.endsWith('/stop/status')) json = Object.assign(stop, { status: body.status })
      else if (path.endsWith('/complete')) json = Object.assign(order, { status: 'delivered' })
      else {
        expect(req.headers()['idempotency-key'] ?? req.headers()['x-idempotency-key']).toBeTruthy()
        json = { id: 'order', status: 'new', total_minor: 150000 }
      }
    } else if (req.method() !== 'GET' && /shop|checkout|cart/.test(path)) shopWrites++
    await route.fulfill({ json })
  })
  return { writes, shopWrites: () => shopWrites }
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
  expect(await page.getByRole('dialog').evaluateAll((dialogs) => dialogs.every((d) => d.scrollWidth <= d.clientWidth + 1))).toBe(true)
}

test('direct inventory order bypasses the retail cart', async ({ page }) => {
  const solo = page.viewportSize()?.width === 360
  const { writes, shopWrites } = await setup(page, 'master', solo)
  await page.goto(solo ? '/inventory' : '/inventory?organization_id=salon')
  await page.getByTestId('inventory-order-supplier').tap()
  await expect(page).toHaveURL(/inventory\?order=direct/)
  await expect(page.locator('.saloni-mobile-bar').getByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/')
  await page.getByLabel('Поставщик').selectOption(supplier.id)
  await page.getByLabel('Поиск товаров').fill('7,1')
  await page.getByRole('button', { name: /ColorShade.*Добавить/ }).tap()
  await page.getByLabel('Количество: ColorShade 7.1').fill('2')
  await page.getByLabel('Количество: ColorShade 7.1').blur()
  await fits(page)
  await page.getByRole('button', { name: 'Создать заказ' }).tap()
  await expect(page.getByRole('heading', { name: 'Заказ создан' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть заказ' })).toHaveAttribute('href',
    `/cosmetics/orders?highlight=order&organization_id=${solo ? 'user' : salon.id}`)
  expect(writes).toEqual([{ path: '/v1/commerce/supplier-orders', body: expect.objectContaining({
    location_id: 'personal', supplier_org_id: supplier.id, buyer_org_id: solo ? 'user' : salon.id, items: [{ product_id: product.id, qty: 2 }],
  }) }])
  expect(shopWrites()).toBe(0)
})
test('representative completes work, verifies payment and opens stock', async ({ page }) => {
  const { writes } = await setup(page, 'supplier_rep')
  await page.goto('/')
  await page.getByRole('button', { name: /Сверить остатки/ }).tap()
  await page.getByRole('button', { name: 'Начать задачу' }).tap()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('В работе')).toBeVisible()
  await dialog.getByLabel('Комментарий к задаче').fill('Сверено')
  await dialog.getByRole('button', { name: 'Завершить задачу' }).tap()
  await expect(dialog.getByText('Выполнена')).toBeVisible()
  await dialog.getByRole('button', { name: 'Закрыть' }).tap()
  await page.getByText(/Остановки маршрута/).tap()
  await page.getByRole('button', { name: /Салон на Лесной/ }).tap()
  await dialog.getByRole('button', { name: 'Выполнено' }).tap()
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: /Заказ SX-001/ }).tap()
  await dialog.getByRole('checkbox', { name: 'Оплата получена' }).check()
  await dialog.getByLabel('Получено, ₽').fill('1321')
  await expect(dialog.getByRole('button', { name: 'Подтвердить доставку' })).toBeDisabled()
  await dialog.getByLabel('Получено, ₽').fill('1320,50')
  await fits(page)
  await dialog.getByRole('button', { name: 'Подтвердить доставку' }).tap()
  await expect(page.getByText('Доставка подтверждена')).toBeVisible()
  expect(writes.map((w) => w.body.status ?? w.body.amount_collected_minor)).toEqual(['in_progress', 'done', 'done', 132050])
  expect(writes[1].body.comment).toBe('Сверено')
  await expect(page.getByRole('button', { name: /Студия Линия/ })).toBeVisible()
  await page.getByTestId('rep-warehouse-link').tap()
  await expect(page.getByText(product.name, { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Принять на склад' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Внести поступление' }).tap()
  await expect(page.getByRole('button', { name: 'Принять на склад' })).toBeVisible()
  await fits(page)
})

test('representative confirms only the delivered quantity', async ({ page }) => {
  const { writes } = await setup(page, 'supplier_rep')
  await page.goto('/')
  await page.getByRole('button', { name: /Заказ SX-001/ }).tap()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Передать часть заказа').check()
  await dialog.getByLabel('Передано — Маска').fill('1')
  await dialog.getByLabel('Оплата получена').check()
  await dialog.getByLabel('Получено, ₽').fill('660,26')
  const confirm = dialog.getByRole('button', { name: 'Подтвердить доставку' })
  await expect(confirm).toBeDisabled()
  await dialog.getByLabel('Получено, ₽').fill('660,25')
  await fits(page)
  await confirm.tap()
  await expect(page.getByText('Доставка подтверждена')).toBeVisible()
  expect(writes).toEqual([{ path: '/v1/commerce/rep/deliveries/delivery/complete', body: {
    items: [{ product_id: 'p1', qty_delivered: 1 }], payment_received: true, amount_collected_minor: 66025, note: '',
  } }])
})
