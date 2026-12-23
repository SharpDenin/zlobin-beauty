import { expect, test, type Page } from './helpers/mobile-app'
import { openCalendarControls } from './helpers/calendar'

const client = { id: 'preview-client', email: 'preview@example.test', display_name: 'Анна Смирнова', city: 'Красноярск', roles: ['client'], status: 'active', email_verified: true }
const master = { id: 'preview-profile', user_id: 'preview-master', display_name: 'Мария Кузнецова', city: 'Красноярск', branch_id: 'preview-branch', specializations: ['Окрашивание'], bio: '' }
const branch = { id: 'preview-branch', organization_id: 'preview-salon', name: 'Студия на Павлова', city: 'Красноярск', address_line: 'ул. Павлова, 46', timezone: 'Asia/Krasnoyarsk', pickup_enabled: true }
const service = { id: 'preview-color', name: 'Стрижка и окрашивание', category: 'Окрашивание', duration_minutes: 120, price_minor: 450000, price_display: '4 500 ₽', booking_mode: 'flexible' }
const productId = 'c3e3d6c1-5b63-45db-a642-752ef55da4f9'
const supplierId = '00d8cd9b-189e-4d01-a28b-44eb37080b63'

const visitPath = '/v1/appointments/preview-appointment'
const originalStart = '2030-07-01T04:00:00Z'
const movedStart = '2030-07-02T06:00:00Z'

async function fixture(page: Page, outputStatus = 'pending_confirmation', routePath = `/masters/${master.id}?service=${service.id}`, asMaster = false, fixed = false) {
  const writes: unknown[] = []
  const persona = asMaster || routePath === '/warehouse' || routePath === '/calendar'
    ? { ...client, id: master.user_id, display_name: master.display_name, roles: ['master'] }
    : client
  const visit = {
    id: 'preview-appointment', status: outputStatus, service_id: service.id, service_name: service.name,
    price_minor: service.price_minor, duration_minutes: service.duration_minutes, booking_mode: service.booking_mode,
    master_user_id: master.user_id, client_user_id: client.id, master_display_name: master.display_name,
    client_display_name: client.display_name, starts_at: originalStart, ends_at: '2030-07-01T06:00:00Z',
    location_name: branch.name, location_city: branch.city, location_address: branch.address_line,
    location_timezone: branch.timezone,
  }
  const token = `preview.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture`
  await page.addInitScript(({ token, client }) => {
    localStorage.setItem('zb.auth', JSON.stringify({ accessToken: token, refreshToken: token, user: client }))
    localStorage.setItem('zb.theme', 'dark')
  }, { token, client: persona })
  await page.route(/\/v1\//, async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    let json: unknown = { items: [] }
    if (path === '/v1/auth/me') json = persona
    else if (path === `/v1/masters/${master.id}`) json = { master, services: [{ ...service, booking_mode: fixed ? 'fixed_window' : service.booking_mode }] }
    else if (path === `/v1/branches/${branch.id}`) json = branch
    else if (path === '/v1/branches/pickup') json = { items: [branch] }
    else if (path === `/v1/services/${service.id}/occurrences` && fixed) json = { items: [
      { id: 'preview-occurrence', title: 'Утренний сеанс', starts_at: originalStart, ends_at: visit.ends_at, timezone: branch.timezone, remaining: 1, status: 'scheduled' },
      { id: 'full-occurrence', title: 'Мест нет', starts_at: movedStart, ends_at: '2030-07-02T08:00:00Z', timezone: branch.timezone, remaining: 0, status: 'scheduled' },
    ] }
    else if (path === '/v1/me/master') json = { master, services: [service] }
    else if (path === '/v1/me/working-hours') json = { items: Array.from({ length: 7 }, (_, weekday) => ({ weekday, start_minute: 540, end_minute: 1200 })) }
    else if (path === '/v1/clients/mine') json = { items: [{ id: 'preview-card', user_id: client.id, display_name: client.display_name }] }
    else if (path === '/v1/organizations/mine' && routePath === '/warehouse') json = { items: [{ organization: { id: 'preview-salon', name: 'Студия на Павлова', type: 'salon', city: 'Красноярск', status: 'active' }, roles: ['owner'], branches: [branch] }] }
    else if (path === '/v1/commerce/locations') json = { items: [{ id: 'preview-stock', name: branch.name, kind: 'salon' }] }
    else if (path === '/v1/commerce/products') json = { items: [{ id: productId, organization_id: supplierId, published: true, for_sale: true, name: 'ColorShade 7.1', brand: 'EPICA', sku: 'EP-701', price_minor: 75000, volume_label: '100 мл', unit: 'pcs' }] }
    else if (path === '/v1/commerce/stock') json = { items: [{ product_id: productId, product_name: 'ColorShade 7.1', brand: 'EPICA', sku: 'EP-701', available: 1, status: 'critical', min_stock: 4, price_minor: 75000 }] }
    else if (path === '/v1/suppliers') json = { items: [{ id: supplierId, name: 'EPICA Professional' }] }
    else if (path === '/v1/commerce/supplier-orders' && route.request().method() === 'POST') {
      const request = route.request().postDataJSON()
      writes.push(request)
      json = { id: 'preview-order', status: 'new', total_minor: 150000, currency: 'RUB', payment_method: request.payment_method, desired_at: request.desired_at }
    }
    else if (path === `/v1/masters/${master.user_id}/slots`) {
      const date = url.searchParams.get('date')
      json = {
        timezone: branch.timezone,
        items: ['10:00', '11:00', '13:00', '15:00', '16:00', '17:00'].map((hour) => ({
          starts_at: `${date}T${hour}:00+07:00`,
          ends_at: new Date(Date.parse(`${date}T${hour}:00+07:00`) + 7_200_000).toISOString(),
        })),
        busy: [{ starts_at: `${date}T12:00:00+07:00`, ends_at: `${date}T13:00:00+07:00` }],
      }
    } else if (path === visitPath) json = visit
    else if (path === `${visitPath}/reschedule-options`) {
      json = { timezone: branch.timezone, items: [{ starts_at: movedStart, ends_at: '2030-07-02T08:00:00Z' }] }
    } else if (path === `${visitPath}/reschedule` && route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON())
      visit.starts_at = movedStart
      visit.ends_at = '2030-07-02T08:00:00Z'
      json = visit
    } else if (path === `${visitPath}/cancel` && route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON())
      visit.status = 'cancelled_by_client'
      json = visit
    } else if (path === '/v1/me/subscription' && asMaster) json = { effective_plan: 'premium', features: ['skip_service_scheme'] }
    else if (path === `${visitPath}/complete` && route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON())
      visit.status = 'completed'
      json = visit
    } else if (path === '/v1/appointments' && route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON())
      json = { id: 'preview-appointment', status: outputStatus, location_name: branch.name, location_city: branch.city, location_address: branch.address_line, location_timezone: branch.timezone }
    }
    await route.fulfill({ json })
  })
  await page.goto(routePath, { waitUntil: 'domcontentloaded' })
  return writes
}

test('mobile booking baseline', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE !== '1' || info.project.name !== 'phone-390')
  await fixture(page)
  await page.getByTestId('mp-date').first().click()
  await expect(page.getByTestId('mp-slot').first()).toBeVisible()
  await page.locator('#mp-booking').evaluate((section) => section.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: '../docs/mobile-redesign/booking-before.png', animations: 'disabled' })
})

test('calendar and order baseline', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE !== '1' || info.project.name !== 'phone-390')
  await fixture(page, undefined, '/calendar')
  await expect(page.getByTestId('calendar-mobile')).toBeVisible()
  await page.screenshot({ path: '../docs/mobile-redesign/calendar-before.png', animations: 'disabled' })
  await page.unrouteAll({ behavior: 'wait' })
  await fixture(page, undefined, '/warehouse')
  const order = page.getByRole('heading', { name: /Заказ поставщику/ })
  await expect(order).toBeVisible()
  await order.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: '../docs/mobile-redesign/order-before.png', animations: 'disabled' })
})

test('mobile booking returns to the selected time and sends the guest note', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE === '1' || !/^(?:phone|android|samsung|iphone)-/.test(info.project.name))
  const writes = await fixture(page)
  await expect(page.getByRole('heading', { name: 'Выбор времени' })).toBeVisible()
  await expect(page.getByText('ул. Павлова, 46', { exact: false })).toBeVisible()

  const submitTime = page.getByRole('button', { name: 'Проверить запись' })
  await expect(submitTime).toBeDisabled()
  await expect(page.getByTestId('mp-slot').first()).toBeVisible()
  const slot = page.getByTestId('mp-slot').first()
  await slot.click()
  await expect(slot).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText(/Выбрано:/)).toBeVisible()
  if (info.project.name === 'android-390') {
    await page.screenshot({ path: info.outputPath('booking-after.png'), animations: 'disabled' })
  }
  for (const control of [slot, submitTime, page.getByRole('button', { name: 'Назад' })]) {
    const box = await control.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(48)
    expect(box?.height).toBeGreaterThanOrEqual(48)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
  await submitTime.click()
  await expect(page.getByRole('heading', { name: 'Проверка записи' })).toBeVisible()
  await expect(page.getByText('Итоговая стоимость')).toBeVisible()
  expect(writes).toHaveLength(0)
  await page.getByLabel('Записываю не себя').check()
  const guest = page.getByTestId('booked-for-note')
  await guest.fill('Гостевая запись')
  await expect(page.locator('.saloni-actions')).toHaveCSS('position', 'static')
  await page.getByRole('button', { name: 'Изменить дату и время' }).click()
  await expect(slot).toHaveAttribute('aria-pressed', 'true')
  await submitTime.click()
  await expect(page.getByTestId('booked-for-note')).toHaveValue('Гостевая запись')
  await page.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect(page.getByRole('heading', { name: 'Ожидает подтверждения мастера' })).toBeVisible()
  expect(writes).toEqual([expect.objectContaining({ service_id: service.id, booked_for_other: true, booked_for_note: 'Гостевая запись' })])
})

test('mobile booking shows actual automatic confirmation', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE === '1' || !/^(?:phone|android|samsung|iphone)-/.test(info.project.name))
  await fixture(page, 'confirmed')
  await page.getByTestId('mp-slot').first().click()
  await page.getByRole('button', { name: 'Проверить запись' }).click()
  await page.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect(page.getByRole('heading', { name: 'Подтверждена' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть запись' })).toHaveAttribute('href', '/appointments/preview-appointment')
})

test('desktop booking keeps the existing layout and automatic slot transition', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE === '1' || info.project.name !== 'laptop-1366')
  await fixture(page)
  await page.getByTestId('mp-date').first().click()
  await page.getByTestId('mp-slot').first().click()
  await expect(page.locator('#mp-booking').getByRole('heading', { name: 'Итого' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Подтвердить запись' })).toBeVisible()
  expect(await page.locator('body').evaluate((body) => getComputedStyle(body).getPropertyValue('--color-background').trim())).not.toBe('#eaf1f2')
})

test('mobile fixed sessions only allow booking an available occurrence', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE === '1' || !/^(?:android|samsung|iphone)-/.test(info.project.name))
  const writes = await fixture(page, 'confirmed', undefined, false, true)
  await expect(page.getByRole('heading', { name: 'Доступные сеансы' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Мест нет/ })).toBeDisabled()
  await page.getByRole('button', { name: /Утренний сеанс/ }).click()
  await page.getByRole('button', { name: 'Проверить запись' }).click()
  await expect(page.getByText('Точный адрес не указан')).toBeVisible()
  await page.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect(page.getByRole('heading', { name: 'Подтверждена' })).toBeVisible()
  expect(writes).toEqual([expect.objectContaining({ occurrence_id: 'preview-occurrence', starts_at: originalStart })])
})

test('calendar free slot opens real booking with existing client and master', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE === '1' || !/^(?:android|samsung|iphone)-/.test(info.project.name))
  const writes = await fixture(page, undefined, '/calendar?view=day', true)
  const calendar = page.getByTestId('calendar-mobile')
  await expect(calendar).toBeVisible()
  const nav = page.getByRole('group', { name: 'Навигация по дате' })
  await expect(nav.getByRole('button', { name: 'Сегодня' })).toBeVisible()
  await expect(page.getByTestId('calendar-view-tabs')).toHaveCount(0)
  const controls = await openCalendarControls(page)
  await expect(controls.getByTestId('calendar-view-tabs').getByRole('button', { name: 'Неделя' })).toBeVisible()
  await controls.getByRole('button', { name: 'Закрыть' }).click()
  for (const control of [nav.getByRole('button', { name: 'Вперёд' }), page.getByRole('button', { name: '+ Запись', exact: true })]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  if (process.env.SALONIX_SCREENSHOTS === '1') {
    await page.screenshot({ path: info.outputPath('calendar-booking.png'), animations: 'disabled' })
  }
  await nav.getByRole('button', { name: 'Вперёд' }).click()
  await calendar.getByRole('button', { name: '09:00', exact: true }).tap()
  const dialog = page.getByRole('dialog', { name: 'Новая запись' })
  await expect(dialog.getByText('Мастер: Мария Кузнецова')).toBeVisible()
  const start = dialog.getByLabel('Дата и время')
  await expect(start).toHaveValue(/T09:00$/)
  const startDay = (await start.inputValue()).split('T')[0]
  await dialog.getByLabel('Клиент').tap()
  await dialog.getByRole('button', { name: client.display_name }).tap()
  await dialog.getByLabel('Услуга').fill('стриж')
  await dialog.getByRole('button', { name: /Стрижка и окрашивание/ }).tap()
  await expect(dialog.getByText(/Окончание:.*11:00.*120 мин/)).toBeVisible()
  // The slot API only offers 10:00 and later for this service.
  await expect(dialog.getByText(/Выбранное время недоступно/)).toBeVisible()
  expect(await dialog.evaluate(root => {
    const sheet = root.querySelector('[data-overlay-scroll]') ?? root
    const bounds = sheet.getBoundingClientRect()
    return sheet.scrollWidth <= sheet.clientWidth + 1 &&
      [...sheet.querySelectorAll('input, button, select, textarea')].every(control => {
        const box = control.getBoundingClientRect()
        return !box.width || (box.left >= bounds.left - 1 && box.right <= bounds.right + 1)
      })
  })).toBe(true)
  await expect(dialog.getByRole('button', { name: 'Сохранить запись' })).toBeDisabled()
  await dialog.getByRole('button', { name: '10:00', exact: true }).tap()
  await expect(start).toHaveValue(`${startDay}T10:00`)
  await expect(dialog.getByText('Время свободно')).toBeVisible()
  await dialog.getByRole('button', { name: 'Сохранить запись' }).click()
  await expect(page.getByRole('dialog', { name: 'Запись создана' }).getByRole('status')).toHaveText('Ожидает подтверждения')
  expect(writes).toEqual([expect.objectContaining({ master_id: master.id, client_user_id: client.id, service_id: service.id, starts_at: `${startDay}T03:00:00.000Z` })])
})

test('warehouse searches the supplier catalog and sends an order from stock', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE === '1' || !/^(?:android|samsung|iphone)-/.test(info.project.name))
  const writes = await fixture(page, undefined, '/warehouse')
  const search = page.getByLabel('Поиск', { exact: true })
  await search.fill('EP-701')
  await page.getByLabel('Статус', { exact: true }).selectOption('low')
  await expect(page.getByText('ColorShade 7.1', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Пополнить' }).click()
  await expect(page.getByRole('heading', { name: 'Новый заказ' })).toBeVisible()
  await expect(page.getByLabel('Поиск товаров')).toHaveValue('EP-701')
  await page.getByLabel('Поставщик').selectOption(supplierId)
  await page.getByLabel('Поиск товаров').fill('7,1')
  await expect(page.getByRole('button', { name: /ColorShade.*Добавить/ })).toBeVisible()
  await page.getByLabel('Поиск товаров').fill('EP-701')
  await page.getByRole('button', { name: /ColorShade.*Добавить/ }).click()
  await page.getByLabel('Количество: ColorShade 7.1').fill('2')
  await page.getByLabel('Количество: ColorShade 7.1').blur()
  await page.getByLabel('Филиал получения').selectOption(branch.id)
  await page.getByLabel('Желаемая дата доставки').fill('2030-07-02')
  await page.getByLabel('Желаемая дата доставки').blur()
  await page.getByLabel('Способ оплаты').selectOption('bank_transfer')
  await expect(page.locator('.saloni-actions')).toContainText(/1\s500/)
  await expect(page.locator('.saloni-actions')).toHaveCSS('position', 'sticky')
  if (info.project.name === 'android-390') {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: info.outputPath('order-after.png'), animations: 'disabled' })
  }
  const submit = page.getByRole('button', { name: 'Создать заказ' })
  expect((await submit.boundingBox())?.height).toBeGreaterThanOrEqual(48)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
  await submit.click()
  await expect(page.getByText('Дождитесь подтверждения поставщика.')).toBeVisible()
  await expect(page.getByText('Оплата: Банковский перевод')).toBeVisible()
  expect(writes).toEqual([expect.objectContaining({
    supplier_org_id: supplierId,
    location_id: 'preview-stock',
    destination_branch_id: branch.id,
    desired_at: '2030-07-02T05:00:00.000Z',
    payment_method: 'bank_transfer',
    items: [{ product_id: productId, qty: 2 }],
  })])
})

test('client can reschedule and cancel with consequences before confirmation', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE === '1' || !/^(?:android|samsung|iphone)-/.test(info.project.name))
  const writes = await fixture(page, 'confirmed', '/appointments/preview-appointment')
  await expect(page.getByRole('button', { name: 'Начать приём' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Перенести', exact: true }).click()
  await page.getByRole('radio', { name: '13:00' }).click()
  const confirmation = page.getByTestId('reschedule-confirm')
  await expect(confirmation.getByText('После переноса прежнее время освободится.')).toBeVisible()
  expect(writes).toHaveLength(0)
  await confirmation.getByRole('button', { name: 'Перенести', exact: true }).click()
  await expect(confirmation).toBeHidden()
  await expect(page.getByText('Запись перенесена', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Отменить запись' }).click()
  const cancel = page.getByRole('dialog', { name: 'Отмена записи' })
  await expect(cancel.getByText('Отменённую запись нельзя восстановить.', { exact: false })).toBeVisible()
  await cancel.getByLabel('Причина отмены').fill('Изменились планы')
  await cancel.getByRole('button', { name: 'Оставить запись' }).click()
  await expect(cancel).toBeHidden()
  expect(writes).toEqual([{ starts_at: movedStart }])
  await page.getByRole('button', { name: 'Отменить запись' }).click()
  await expect(cancel.getByLabel('Причина отмены')).toHaveValue('Изменились планы')
  await cancel.getByRole('button', { name: 'Подтвердить отмену' }).click()
  await expect(cancel).toBeHidden()
  await expect(page.getByTestId('appointment-summary').getByText('Отменена клиентом', { exact: true })).toBeVisible()
  expect(writes).toEqual([{ starts_at: movedStart }, { reason: 'Изменились планы' }])
})

test('assigned master completes an in-progress visit under the existing rules', async ({ page }, info) => {
  test.skip(process.env.SALONIX_BASELINE === '1' || !/^(?:android|samsung|iphone)-/.test(info.project.name))
  const writes = await fixture(page, 'in_progress', '/appointments/preview-appointment', true)
  await expect(page.getByText('После сохранения визит будет отмечен завершённым.')).toBeVisible()
  await page.getByTestId('skip-scheme').check()
  const finish = page.getByTestId('complete-appointment')
  await expect(finish).toBeDisabled()
  await page.getByLabel('Подтверждаю, что схема не раскрывается').check()
  await finish.click()
  await expect(page.getByTestId('appointment-summary').getByText('Завершена', { exact: true })).toBeVisible()
  expect(writes).toEqual([expect.objectContaining({ skipped: true })])
})
