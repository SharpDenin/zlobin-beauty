import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

// Mutates the isolated QA seed only, including one direct order for the demo Estel SKU.
const ui = 'http://127.0.0.1:15173'
const gateway = 'http://127.0.0.1:18090'
const clientEmail = 'client4@demo.local'
const timezoneId = 'Europe/Moscow'

test.skip(process.env.SALON_X_QA !== '1', 'Только для изолированного стенда с демоданными')
test.use({ timezoneId })

type Session = {
  access_token: string
  refresh_token: string
  user: { id: string; display_name: string }
}
type Appointment = {
  id: string
  status: string
  starts_at: string
  ends_at: string
  organization_id: string
  branch_id: string
}
type Stock = { product_id: string; available: number; qty_incoming: number; qty_on_hand: number; qty_reserved: number }
type Product = { id: string; name: string; brand: string; sku: string }
type Recipe = { id: string; name?: string; components?: unknown[] }

async function authenticate(request: APIRequestContext, email: string) {
  const response = await request.post(gateway + '/v1/auth/login', {
    data: { email, password: process.env.SEED_PASSWORD || 'Password123!' },
    maxRedirects: 0,
  })
  expect(response.ok(), 'Вход ' + email + ' HTTP ' + response.status()).toBe(true)
  const session: Session = await response.json()
  async function api<T>(path: string, data?: object): Promise<T> {
    const res = await request.fetch(gateway + path, {
      method: data ? 'POST' : 'GET', data, maxRedirects: 0,
      headers: { Authorization: 'Bearer ' + session.access_token },
    })
    if (!res.ok()) throw new Error(path + ' HTTP ' + res.status() + ' ' + (await res.text()).slice(0, 250))
    return res.json()
  }
  return { ...session, api }
}

async function login(page: Page, email: string) {
  page.setDefaultTimeout(15_000)
  const prompt = page.getByTestId('email-verify-prompt-dismiss')
  await page.addLocatorHandler(prompt, () => prompt.click())
  const session = await authenticate(page.request, email)
  await page.addInitScript(({ origin, auth }) => {
    if (location.origin === origin && !localStorage.getItem('zb.auth')) {
      localStorage.setItem('zb.auth', JSON.stringify(auth))
    }
  }, {
    origin: ui,
    auth: { accessToken: session.access_token, refreshToken: session.refresh_token, user: session.user },
  })
  return session
}

async function submit<T>(page: Page, method: 'POST' | 'PUT', path: string, click: () => Promise<void>): Promise<T> {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === method && new URL(r.url()).pathname === path),
    click(),
  ])
  // The production QA build uses nginx's same-origin /v1/ proxy.
  expect(new URL(response.url()).origin).toBe(ui)
  if (!response.ok()) throw new Error(path + ' HTTP ' + response.status() + ' ' + (await response.text()).slice(0, 250))
  return response.json()
}

// The seeded salon is in Krasnoyarsk (UTC+7), the phone is in Moscow.
function salonTime(ms: number) {
  return new Date(ms + 7 * 3600000).toISOString().slice(0, 16)
}

async function findSlots(master: Awaited<ReturnType<typeof login>>) {
  for (let days = 3; days <= 21; days++) {
    const date = salonTime(Date.now() + days * 86400000).slice(0, 10)
    const slots = await master.api<{ items: { starts_at: string }[] }>(
      '/v1/masters/' + master.user.id + '/slots?date=' + date + '&duration_minutes=180&timezone=Asia%2FKrasnoyarsk',
    )
    if (slots.items?.length >= 2) return slots.items.slice(0, 2).map(slot => slot.starts_at)
  }
  throw new Error('В расписании мастера нет двух свободных интервалов для окрашивания')
}

test('QA · Общий поиск нового клиента по имени и телефону, отмена и освобождение времени', async ({
  page, browser, request, baseURL,
}) => {
  expect(baseURL).toBe(ui)
  expect(process.env.VITE_API_BASE_URL).toBe(gateway)
  const master = await login(page, 'master1@demo.local')
  const id = randomUUID().slice(0, 8)
  const email = 'calendar-' + id + '@demo.local'
  const phone = '+7900' + String(parseInt(id, 16) % 10000000).padStart(7, '0')
  const name = 'Клиент QA ' + id
  const create = await request.post(gateway + '/v1/auth/register', {
    data: { email, phone, display_name: name, password: process.env.SEED_PASSWORD || 'Password123!' },
    maxRedirects: 0,
  })
  expect(create.ok()).toBe(true)
  const clientPage = await browser.newPage({ baseURL, viewport: page.viewportSize(), timezoneId })
  try {
    const client = await login(clientPage, email)
    const [first] = await findSlots(master)
    await page.goto('/calendar?view=week')
    await page.getByTestId('calendar-new-booking').click()
    const form = page.getByTestId('calendar-booking-form')
    const search = form.locator('#calendar-booking-client')
    const match = form.getByRole('group', { name: 'Результаты поиска' }).getByRole('button').filter({ hasText: name })
    for (const q of [name, phone]) {
      const results = page.waitForResponse(r => {
        const url = new URL(r.url())
        return url.pathname === '/v1/contacts/search' && url.searchParams.get('q') === q
          && url.searchParams.get('clients_only') === 'true'
      })
      await search.fill(q)
      expect((await results).status()).toBe(200)
      await expect(match).toHaveCount(1)
    }
    await match.click()
    await form.locator('#calendar-booking-service').fill('Окрашивание')
    await form.getByRole('button', { name: /^Окрашивание · 180 мин/ }).click()
    await form.locator('#calendar-booking-start').fill(salonTime(Date.parse(first)))
    await expect(form.getByText('Время свободно')).toBeVisible()
    const booking = await submit<Appointment>(page, 'POST', '/v1/appointments',
      () => form.getByRole('button', { name: 'Сохранить запись' }).click())
    expect(booking).toMatchObject({ client_user_id: client.user.id, master_user_id: master.user.id })
    const path = '/v1/appointments/' + booking.id
    await clientPage.goto('/appointments/' + booking.id)
    await clientPage.getByRole('button', { name: 'Отменить запись' }).click()
    const dialog = clientPage.getByRole('dialog', { name: 'Отмена записи' })
    await dialog.getByLabel(/Причина отмены/).fill('Изменились планы')
    await submit(clientPage, 'POST', path + '/cancel',
      () => dialog.getByRole('button', { name: 'Подтвердить отмену' }).click())
    await expect(clientPage.getByTestId('appointment-summary')).toContainText('Отменена клиентом')
    expect(await master.api(path)).toMatchObject({ status: 'cancelled_by_client', cancel_reason: 'Изменились планы' })
    expect((await findSlots(master))[0]).toBe(first)
  } finally {
    await clientPage.close()
  }
})

test('QA · Два клиента одновременно бронируют одно время через Gateway', async ({ request, baseURL }) => {
  expect(baseURL).toBe(ui)
  expect(process.env.VITE_API_BASE_URL).toBe(gateway)
  const master = await authenticate(request, 'master1@demo.local')
  const clients = await Promise.all(['client1@demo.local', clientEmail].map(email => authenticate(request, email)))
  const profile = await master.api<{ master: { id: string }; services: { id: string; name: string }[] }>('/v1/me/master')
  const service = profile.services.find(item => item.name === 'Окрашивание')
  if (!service) throw new Error('В демоданных мастера отсутствует услуга «Окрашивание»')
  const [first] = await findSlots(master)
  const attempts = await Promise.all(clients.map(client => request.post(gateway + '/v1/appointments', {
    headers: { Authorization: 'Bearer ' + client.access_token, 'Idempotency-Key': randomUUID() },
    data: { master_id: profile.master.id, service_id: service.id, starts_at: first }, maxRedirects: 0,
  })))
  try {
    expect(attempts.map(r => r.status()).sort()).toEqual([201, 409])
    const winner = attempts.findIndex(r => r.status() === 201)
    const booking = await attempts[winner].json()
    expect(booking.client_user_id).toBe(clients[winner].user.id)
    expect(Date.parse(booking.starts_at)).toBe(Date.parse(first))
    expect(await attempts[1 - winner].json()).toMatchObject({ error: { code: 'appointment_time_conflict' } })
    expect(await findSlots(master)).not.toContain(first)
  } finally {
    for (const [index, response] of attempts.entries()) {
      if (response.status() !== 201) continue
      const { id } = await response.json()
      await clients[index].api('/v1/appointments/' + id + '/cancel', { reason: 'Проверка конкуренции QA' })
    }
  }
  expect((await findSlots(master))[0]).toBe(first)
})

test('QA · Календарь, скрытая формула, повторное окрашивание и заказ недостачи', async ({
  page, browser, request, baseURL,
}, testInfo) => {
  test.setTimeout(180_000)
  expect(baseURL).toBe(ui)
  expect(process.env.VITE_API_BASE_URL).toBe(gateway)
  const clientPage = await browser.newPage({ baseURL, viewport: page.viewportSize(), timezoneId })
  try {
    const master = await login(page, 'master1@demo.local')
    const client = await login(clientPage, clientEmail)
    const profile = await master.api<{
      master: { id: string; organization_id: string }
      services: { id: string; name: string }[]
    }>('/v1/me/master')
    const service = profile.services.find(item => item.name === 'Окрашивание')
    if (!service) throw new Error('В демоданных мастера отсутствует услуга «Окрашивание»')
    const [first, second] = await findSlots(master)

    const booking = await test.step('Записать клиента из общего поиска по времени салона', async () => {
      await page.goto('/calendar?view=week')
      await expect(page.getByRole('heading', { name: 'Мой календарь', exact: true })).toBeVisible()
      await page.getByTestId('calendar-new-booking').click()
      const form = page.getByTestId('calendar-booking-form')
      await form.locator('#calendar-booking-client').fill(clientEmail)
      await form.getByRole('group', { name: 'Результаты поиска' }).getByRole('button')
        .filter({ hasText: client.user.display_name }).click()
      await form.locator('#calendar-booking-service').fill(service.name)
      await form.getByRole('button', { name: /^Окрашивание · 180 мин/ }).click()
      await form.locator('#calendar-booking-start').fill(salonTime(Date.parse(first)))
      await expect(form.getByText('Время свободно')).toBeVisible()
      const result = await submit<Appointment>(page, 'POST', '/v1/appointments',
        () => form.getByRole('button', { name: 'Сохранить запись' }).click())
      expect(result).toMatchObject({
        client_user_id: client.user.id, master_user_id: master.user.id, service_id: service.id,
        organization_id: profile.master.organization_id,
      })
      expect(Date.parse(result.starts_at)).toBe(Date.parse(first))
      return result
    })

    const visit = '/v1/appointments/' + booking.id
    const summary = page.getByTestId('appointment-summary')
    await test.step('Отклонить повторную запись, подтвердить визит и перенести его с изменением длительности', async () => {
      const conflict = await clientPage.request.post(gateway + '/v1/appointments', {
        headers: { Authorization: 'Bearer ' + client.access_token, 'Idempotency-Key': randomUUID() },
        data: { master_id: profile.master.id, service_id: service.id, starts_at: first }, maxRedirects: 0,
      })
      expect(conflict.status()).toBe(409)
      expect(await conflict.text()).toContain('appointment_time_conflict')
      await page.getByRole('link', { name: 'Открыть запись', exact: true }).click()
      if (booking.status === 'pending_confirmation') {
        const review = page.getByTestId('open-client-card-before-confirm')
        const confirm = page.getByTestId('confirm-appointment')
        await expect(review.or(confirm)).toBeVisible()
        if (await review.isVisible()) {
          await review.click()
          await expect(page.getByTestId('client-card-page')).toBeVisible()
          await page.getByTestId('client-card-back-to-appointment').click()
        }
        await confirm.click()
      }
      await expect(summary).toContainText('Подтверждена')
      const moved = await master.api<Appointment>(visit + '/reschedule', { starts_at: second, duration_minutes: 165 })
      expect(Date.parse(moved.starts_at)).toBe(Date.parse(second))
      expect(Date.parse(moved.ends_at) - Date.parse(moved.starts_at)).toBe(165 * 60000)
      await page.reload()
      await expect(summary).toContainText(salonTime(Date.parse(second)).slice(11))
      await expect(summary).toContainText('165 мин')
    })

    const supplier = (await master.api<{ items: { id: string; name: string }[] }>('/v1/suppliers'))
      .items.find(item => item.name === 'ПрофиКосмет')
    if (!supplier) throw new Error('Нет демопоставщика «ПрофиКосмет»')
    const product = (await master.api<{ items: Product[] }>('/v1/commerce/products?organization_id=' + supplier.id))
      .items.find(item => item.sku === 'S1-EST-ESX-001')
    if (!product) throw new Error('Не найден демонстрационный краситель Estel')
    expect(product).toMatchObject({ name: 'Essex краска', brand: 'Estel', unit: 'pcs', organization_id: supplier.id })
    const seller = await authenticate(request, 'supplier1@demo.local')
    const sellerOrgs = await seller.api<{ items: { organization: { id: string } }[] }>('/v1/organizations/mine')
    expect(sellerOrgs.items.map(item => item.organization.id)).toContain(supplier.id)
    const inventory = async () => (await master.api<{ items: Stock[] }>(
      '/v1/me/inventory?organization_id=' + booking.organization_id,
    )).items.find(row => row.product_id === product.id)
    let stock = await inventory()
    if (!stock || stock.available <= 0) {
      await master.api('/v1/me/inventory/adjust', {
        organization_id: booking.organization_id, product_id: product.id,
        qty: 1, reason: 'QA повторное окрашивание', idempotency_key: randomUUID(),
      })
      stock = await inventory()
    }
    if (!stock || stock.available <= 0) throw new Error('Краситель не появился на складе мастера')
    const required = Math.ceil(stock.available + (stock.qty_incoming ?? 0)) + 2
    const doses = ['1', String(required - 1)]
    const dye = 'Формула QA ' + randomUUID().slice(0, 8)
    const notes = 'Заметка QA ' + randomUUID().slice(0, 8)
    await test.step('Завершить визит со скрытой формулой из двух дозировок одного красителя', async () => {
      await page.getByRole('button', { name: 'Начать приём' }).click()
      const scheme = page.getByTestId('service-scheme-form')
      await scheme.locator('#scheme-technique').fill('Тонирование')
      await scheme.locator('#scheme-dye').fill(dye)
      await scheme.locator('#scheme-proportions').fill('1:2')
      await scheme.locator('#scheme-oxidizer').fill('6%')
      await scheme.locator('#scheme-notes').fill(notes)
      await scheme.getByRole('button', { name: 'Добавить дозировку' }).click()
      for (const [index, quantity] of doses.entries()) {
        const dose = scheme.getByRole('group', { name: 'Дозировка ' + (index + 1) })
        await dose.getByLabel('Продукт / материал').fill(product.sku)
        await dose.getByLabel('Бренд').fill(product.brand)
        await dose.getByLabel('Количество').fill(quantity)
        await dose.getByLabel('Единица').selectOption({ label: 'шт' })
      }
      await page.getByTestId('omit-formula').check()
      const done = await submit<Appointment>(page, 'POST', visit + '/complete',
        () => page.getByTestId('complete-appointment').click())
      expect(done.status).toBe('completed')
      await expect(summary).toContainText('Завершена')
    })

    const card = await client.api<{ id: string }>('/v1/clients/appointment/' + booking.id)
    const formulas = '/v1/clients/id/' + card.id + '/formulas'
    const recipe = await test.step('Сверить права мастера и клиента на состав и заметки в обоих API', async () => {
      const own = (await master.api<{ items: Recipe[] }>(formulas)).items[0]
      expect(own).toMatchObject({
        name: dye, comment: notes, omit_formula: true, redacted: false,
        components: doses.map(qty => ({ label: product.sku, brand: product.brand, qty, unit: 'шт' })),
      })
      const hidden = (await client.api<{ items: Recipe[] }>(formulas)).items[0]
      expect(hidden).toMatchObject({ id: own.id, omit_formula: true, redacted: true, repeat_requested: false })
      for (const field of ['name', 'brand', 'components', 'oxidizer', 'ratio', 'comment']) {
        expect(hidden).not.toHaveProperty(field)
      }
      const scheme = await client.api(visit + '/scheme')
      expect(scheme).toMatchObject({ exists: true, omit_formula: true, formula_redacted: true, components: [], notes: '' })
      for (const secret of [dye, notes, product.sku]) expect(JSON.stringify(scheme)).not.toContain(secret)
      return own
    })

    await test.step('Запросить повторение без раскрытия состава, отменить и снова сохранить выбор', async () => {
      await clientPage.goto('/appointments/' + booking.id)
      await clientPage.getByRole('link', { name: 'Моя карточка и окрашивания' }).click()
      await clientPage.getByTestId('client-tab-analyses').click()
      await expect(clientPage.getByTestId('formula-redacted').first()).toContainText('Состав скрыт')
      for (const secret of [dye, notes, product.sku]) await expect(clientPage.locator('body')).not.toContainText(secret)
      const checkbox = clientPage.getByRole('checkbox', { name: 'Как в прошлый раз' })
      for (const requested of [true, false, true]) {
        await expect(checkbox).toBeChecked({ checked: !requested })
        const saved = await submit(clientPage, 'PUT', formulas + '/' + recipe.id + '/repeat',
          () => checkbox.click())
        expect(saved).toMatchObject({ repeat_requested: requested })
        await expect(checkbox).toBeChecked({ checked: requested })
        await expect(clientPage.getByTestId('formula-preference')).toContainText(
          requested ? 'Мастер увидит пожелание' : 'Попросить мастера повторить',
        )
        await clientPage.reload()
        await expect(checkbox).toBeChecked({ checked: requested })
        await expect(clientPage.getByTestId('formula-stock')).toHaveCount(0)
      }
    })

    const current = await inventory()
    if (!current) throw new Error('Товар исчез со склада после завершения визита')
    const { qty_on_hand: initialQuantity, qty_reserved: reserved } = current
    const available = Math.max(0, current.available)
    const incoming = Math.max(0, current.qty_incoming ?? 0)
    const shortage = Math.ceil(required - available - incoming)
    expect(shortage).toBeGreaterThanOrEqual(2)
    const orders = '/v1/commerce/supplier-orders'
    const submitted: string[] = []
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === orders) submitted.push(req.url())
    })
    const stockPanel = page.getByTestId('formula-stock')
    const orderButton = stockPanel.getByRole('button', { name: 'Заказать недостающее' })
    const create = page.getByRole('button', { name: 'Создать заказ' })
    async function checkStock(accepted: number) {
      const onHand = available + accepted
      const expected = incoming + shortage - accepted
      expect(await inventory()).toMatchObject({
        qty_on_hand: initialQuantity + accepted, qty_reserved: reserved,
        available: onHand, qty_incoming: expected,
      })
      await page.goto('/clients/' + card.id)
      await expect(stockPanel).toContainText('Нужно ' + required + ' шт · Есть ' + onHand + ' · В пути ' + expected)
      await expect(stockPanel).toContainText(onHand >= required ? 'В наличии' : 'Хватит после поставки')
      await expect(orderButton).toHaveCount(0)
    }

    await test.step('Проверить остатки, ожидаемые поставки и черновик заказа без отправки', async () => {
      await page.goto('/clients/' + card.id)
      await expect(stockPanel).toContainText('Нужно ' + required + ' шт · Есть ' + available + ' · В пути ' + incoming)
      await expect(stockPanel).toContainText('Заказать ' + shortage + ' шт')
      await stockPanel.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('repeat-stock.png') })
      await orderButton.click()
      await expect(page).toHaveURL(/inventory\?order=direct/)
      await expect(page.locator('#saloni-order-supplier')).toHaveValue(supplier.id)
      await expect(page.locator('.saloni-order-qty')).toHaveCount(1)
      await expect(page.getByLabel('Количество: ' + product.name)).toHaveValue(String(shortage))
      await expect(create).toBeEnabled()
      expect(submitted).toEqual([])
    })

    const order = await test.step('Мастер подтверждает прямой заказ в филиал визита', async () => {
      await page.locator('#saloni-order-destination').selectOption(booking.branch_id)
      await page.locator('#saloni-order-note').fill('QA повторное окрашивание ' + booking.id)
      const created = await submit<{ id: string }>(page, 'POST', orders, () => create.click())
      expect(created).toMatchObject({
        status: 'new', buyer_org_id: booking.organization_id, supplier_org_id: supplier.id,
        destination_branch_id: booking.branch_id, items: [{ product_id: product.id, qty_ordered: shortage }],
      })
      await expect(page.getByRole('heading', { name: 'Заказ создан' })).toBeVisible()
      expect(submitted).toHaveLength(1)
      await checkStock(0)
      return created
    })

    const orderPath = orders + '/' + order.id
    await test.step('Поставщик подтверждает, собирает и доставляет заказ по API', async () => {
      const start = Date.now() + 2 * 3600000
      const planned = new Date(start).toISOString()
      await seller.api(orderPath + '/transition', { status: 'confirmed' })
      await seller.api(orderPath + '/delivery/schedule', {
        window_start: planned, window_end: new Date(start + 2 * 3600000).toISOString(), planned_delivery_at: planned,
      })
      await seller.api(orderPath + '/transition', { status: 'picking', estimated_delivery_at: planned })
      await seller.api(orderPath + '/transition', { status: 'ready_for_dispatch' })
      for (const step of ['in-transit', 'arrived', 'delivered']) {
        const delivery = await seller.api(orderPath + '/delivery/' + step, {})
        expect(delivery).toMatchObject({ order_id: order.id, status: step.replace('-', '_') })
      }
      await checkStock(0)
    })

    const receipts = '/inventory/receipts?organization_id=' + booking.organization_id
    const openReceipt = page.locator('a[data-testid="open-receipt"][href*="' + order.id + '"]')
    for (const accepted of [1, shortage]) {
      const partial = accepted < shortage
      const remaining = partial ? shortage : shortage - 1
      const qty = partial ? 1 : remaining
      await test.step(partial ? 'Частичная приёмка и повтор запроса' : 'Полная приёмка и пересчёт в карточке', async () => {
        await page.goto(receipts)
        await openReceipt.click()
        await expect(page.getByTestId('receipt-header')).toContainText(booking.id)
        await expect(page.getByTestId('receipt-item')).toContainText(product.name)
        await expect(page.getByTestId('qty-accepted')).toHaveValue(String(remaining))
        await expect(page.getByTestId('commit-receipt')).toBeDisabled()
        await page.getByTestId('qty-accepted').fill(String(qty))
        await page.getByTestId('item-checked').check()
        await page.getByTestId('commit-receipt').click()
        await expect(page.getByTestId('receipt-summary')).toContainText('В склад попадёт только принятое: ' + qty)
        const accept = orderPath + '/accept'
        const [sent, received] = await Promise.all([
          page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === accept),
          submit(page, 'POST', accept, () => page.getByTestId('confirm-receipt').click()),
        ])
        const expected = {
          id: order.id, status: partial ? 'accepted_partial' : 'accepted_full',
          items: [{ product_id: product.id, qty_ordered: shortage, qty_accepted: accepted }],
        }
        expect(received).toMatchObject(expected)
        await expect(page).toHaveURL(ui + '/inventory?organization_id=' + booking.organization_id)
        const payload = sent.postDataJSON()
        expect(payload.idempotency_key).toBeTruthy()
        expect(await master.api(accept, payload)).toMatchObject(expected)
        await checkStock(accepted)
      })
    }
    await stockPanel.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('repeat-received.png') })
    await page.goto(receipts)
    await page.getByTestId('receipts-history-tab').click()
    await openReceipt.click()
    await expect(page.getByTestId('receipt-completed')).toContainText('принято ' + shortage)
    await expect(page.getByTestId('receipt-form')).toHaveCount(0)
    expect(submitted).toHaveLength(1)
  } finally {
    await clientPage.close()
  }
})
