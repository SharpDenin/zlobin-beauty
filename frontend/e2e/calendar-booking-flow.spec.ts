import { expect, test, type Page } from './helpers/mobile-app'
import { chooseCalendarView, openCalendarControls } from './helpers/calendar'

const timezone = 'Asia/Krasnoyarsk'
const day = '2027-01-13'
const start = `${day}T02:00:00.000Z`
const organization = { id: 'salon', name: 'Студия', city: 'Красноярск', type: 'salon', status: 'active' }
const branch = { id: 'central', organization_id: organization.id, name: 'Центральный', city: organization.city, timezone, active: true }
const otherBranch = { ...branch, id: 'north', name: 'Северный' }
const master = { id: 'master-profile', user_id: 'master-user', display_name: 'Мария Кузнецова', branch_id: branch.id,
  organization_id: organization.id, city: organization.city, published: true }
const client = { id: 'client-card', user_id: 'client-user', display_name: 'Анна Смирнова', organization_id: organization.id }
const service = { id: 'haircut', name: 'Стрижка', duration_minutes: 60, price_minor: 350000,
  organization_id: organization.id, published: true, booking_mode: 'flexible' }
const queueVisit = {
  id: 'outside-week', status: 'pending_confirmation', service_id: service.id, service_name: 'Запись в марте',
  starts_at: '2027-03-16T04:00:00.000Z', ends_at: '2027-03-16T05:00:00.000Z',
  master_user_id: master.user_id, master_display_name: master.display_name, client_user_id: client.user_id, client_display_name: client.display_name,
  organization_id: organization.id, branch_id: branch.id, location_name: branch.name, location_timezone: timezone,
  duration_minutes: 60, price_minor: 350000,
}
const colorVisits = [
  { id: 'confirmed', status: 'confirmed', service_name: 'Подтверждённая стрижка', starts_at: `${day}T03:00:00.000Z`, ends_at: `${day}T04:00:00.000Z` },
  { id: 'pending', status: 'pending_confirmation', service_name: 'Новая заявка', starts_at: `${day}T04:00:00.000Z`, ends_at: `${day}T05:00:00.000Z` },
  { id: 'terminal', status: 'completed', service_name: 'Завершённый уход', starts_at: `${day}T05:00:00.000Z`, ends_at: `${day}T06:00:00.000Z` },
].map((item) => ({ ...queueVisit, ...item }))
type Actor = 'master' | 'owner' | 'owner-master' | 'admin' | 'client'

test.use({ hasTouch: true, timezoneId: 'America/New_York', serviceWorkers: 'block' })

async function fixture(page: Page, actor: Actor, path: string, {
  profile = true, anotherBranch = false, failFirstWrite = false, existing = false, savedView,
}: { profile?: boolean; anotherBranch?: boolean; failFirstWrite?: boolean; existing?: boolean; savedView?: string } = {}) {
  const asMaster = actor === 'master' || actor === 'owner-master'
  const identity = {
    id: asMaster ? master.user_id : actor === 'client' ? client.user_id : `${actor}-user`,
    display_name: asMaster ? master.display_name : client.display_name,
    email: `${actor}@example.test`, city: organization.city, roles: asMaster ? ['master'] : ['client'],
    status: 'active', email_verified: true,
  }
  const actorOrgRole = actor === 'owner-master' ? 'owner' : actor === 'owner' || actor === 'admin' ? actor : null
  const token = `preview.${Buffer.from(JSON.stringify({ exp: 2_000_000_000 })).toString('base64url')}.fixture`
  const writes: Array<{ path: string; body: Record<string, unknown> | null; key?: string }> = []
  const requests: string[] = []
  const target = { ...queueVisit, cancel_reason: '', requires_client_card_view: asMaster }
  let hidden = true
  let createCount = 0
  await page.clock.setFixedTime(new Date(`${day}T01:45:00.000Z`))
  await page.addInitScript(({ identity, token, branchId }) => {
    localStorage.setItem('zb.auth', JSON.stringify({ accessToken: token, refreshToken: token, user: identity }))
    localStorage.setItem('zb.theme', 'dark')
    localStorage.setItem('sx.selectedBranch', branchId)
  }, { identity, token, branchId: anotherBranch ? otherBranch.id : branch.id })
  await page.route(/\/v1\//, async (route) => {
    const url = new URL(route.request().url())
    const p = url.pathname
    const method = route.request().method()
    requests.push(p + url.search)
    if (method === 'POST' && p.startsWith('/v1/appointments')) {
      writes.push({ path: p, body: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] })
    }
    let json: unknown = { items: [] }
    if (p === '/v1/auth/me') json = identity
    else if (p === '/v1/organizations/mine') {
      json = { items: actorOrgRole ? [{ organization, branches: [branch, otherBranch], roles: [actorOrgRole] }] : [] }
    } else if (p === '/v1/me/master') {
      json = asMaster && profile ? { master, services: [service] } : {}
    } else if (p === '/v1/me/preferences' && savedView) {
      json = { preferences: { 'calendar.view.desktop': savedView, 'calendar.view.mobile': savedView } }
    } else if (p === `/v1/organizations/${organization.id}/staff`) {
      json = { items: [
        { user_id: master.user_id, role: 'master', status: 'active' },
        { user_id: 'other-master', role: 'master', status: 'active' },
        { user_id: 'inactive-master', role: 'master', status: 'inactive' },
      ] }
    } else if (p === `/v1/masters/${master.user_id}`) {
      json = { master, services: [
        service,
        { ...service, id: 'fixed', name: 'Сеанс', booking_mode: 'fixed_window' },
        { ...service, id: 'external', name: 'Услуга другого салона', organization_id: 'another-salon' },
      ] }
    } else if (p === '/v1/masters/other-master') {
      json = { master: { ...master, id: 'other-profile', user_id: 'other-master', display_name: 'Дарья Волкова', branch_id: otherBranch.id }, services: [service] }
    } else if (p === `/v1/branches/${branch.id}`) json = branch
    else if (p === '/v1/me/working-hours' || p === '/v1/calendar/working-hours') {
      json = { items: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1200 })) }
    } else if (p === '/v1/clients/mine' && !url.searchParams.has('organization_id')) json = { items: [client] }
    else if (p === `/v1/clients/id/${client.id}`) json = client
    else if (p === `/v1/masters/${master.user_id}/slots`) {
      const date = url.searchParams.get('date')
      json = { timezone, items: ['09:00', '11:00'].map((time) => ({ starts_at: `${date}T${time}:00+07:00` })) }
    } else if (p === '/v1/appointments' && method === 'POST') {
      createCount++
      if (failFirstWrite && createCount === 1) {
        await route.fulfill({ status: 503, json: { error: { code: 'internal', message: 'temporarily unavailable' } } })
        return
      }
      json = { id: 'created-booking', status: route.request().postDataJSON().complete_now ? 'completed' : 'pending_confirmation' }
    } else if (p === '/v1/calendar/appointments') {
      json = { items: [target, ...(existing ? colorVisits : [])].filter((item) =>
        item.branch_id === url.searchParams.get('branch_id') && Date.parse(item.starts_at) >= Date.parse(url.searchParams.get('from')!)
        && Date.parse(item.starts_at) < Date.parse(url.searchParams.get('to')!)) }
    } else if (p === '/v1/appointments/mine') {
      json = { items: url.searchParams.get('hidden') ? (hidden ? [{ ...target, id: 'hidden-visit', service_name: 'Скрытый визит' }] : [])
        : url.searchParams.get('role') === 'client' ? [target, colorVisits[2]]
          : url.searchParams.get('status') === 'pending_confirmation' ? [target] : existing ? colorVisits : [] }
    } else if (p === `/v1/appointments/${queueVisit.id}`) json = target
    else if (p === `/v1/appointments/${queueVisit.id}/confirm`) json = { ...target, status: target.status = 'confirmed' }
    else if (p === `/v1/appointments/${queueVisit.id}/reject`) {
      target.status = asMaster ? 'cancelled_by_master' : 'cancelled_by_salon'
      target.cancel_reason = route.request().postDataJSON().reason
      json = target
    } else if (p === '/v1/appointments/hidden-visit') {
      json = { ...target, id: 'hidden-visit', service_name: 'Скрытый визит', hidden_for_me: hidden }
    } else if (p === '/v1/appointments/hidden-visit/unhide') {
      hidden = false
      await route.fulfill({ status: 204 })
      return
    } else if (p === '/v1/planner/blocks' && existing) {
      json = { items: [{ id: 'planner', title: 'Перерыв', category: 'break', color: '#ffffff', starts_at: '2027-01-14T06:00:00Z', ends_at: '2027-01-14T07:00:00Z',
        owner_user_id: master.user_id }] }
    } else if (p === '/v1/me/work-mode-intervals' && existing) {
      json = { items: [{ id: 'shift', mode: 'percentage', mode_label: 'Работа в салоне', starts_at: '2027-01-15T03:00:00Z',
        ends_at: '2027-01-15T05:00:00Z', master_user_id: master.user_id }] }
    }
    await route.fulfill({ json })
  })
  await page.goto(path, { waitUntil: 'domcontentloaded' })
  return { writes, requests }
}

test('default week: a short grid tap opens real booking in the branch timezone', async ({ page }) => {
  const { writes } = await fixture(page, 'master', '/calendar')
  const week = page.locator('.fc-timeGridWeek-view')
  await expect(week).toBeVisible()
  await expect(page.getByTestId('calendar-new-booking')).toBeEnabled()
  await expect(page.locator('.calendar-wrap')).not.toHaveAttribute('aria-busy', 'true')
  await page.evaluate(async () => { await document.fonts.ready })
  const lane = week.locator('.fc-timegrid-slot-lane[data-time="09:00:00"]')
  await lane.scrollIntoViewIfNeeded()
  const column = week.locator(`.fc-timegrid-col[data-date="${day}"]`)
  const [colBox, laneBox] = await Promise.all([column.boundingBox(), lane.boundingBox()])
  const x = colBox!.x + colBox!.width / 2
  const y = laneBox!.y + laneBox!.height / 4
  if (page.viewportSize()!.width < 600) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)

  const dialog = page.getByRole('dialog', { name: 'Новая запись' })
  await expect(dialog.getByLabel('Дата и время')).toHaveValue(`${day}T09:00`)
  await expect(dialog.getByText(/60 мин \(до выбора услуги\)/)).toBeVisible()
  await dialog.getByLabel('Клиент').click()
  await dialog.getByRole('button', { name: client.display_name }).click()
  await dialog.getByLabel('Услуга').fill('стриж')
  await dialog.getByRole('button', { name: /Стрижка · 60 мин/ }).click()
  await dialog.getByRole('button', { name: 'Сохранить запись' }).click()
  await expect(page.getByRole('dialog', { name: 'Запись создана' }).getByRole('status')).toHaveText('Ожидает подтверждения')
  expect(writes).toEqual([{ path: '/v1/appointments', key: expect.any(String),
    body: { master_id: master.id, client_user_id: client.user_id, service_id: service.id, starts_at: start } }])
})

test('an owner can create a scoped booking from the client card and retry safely', async ({ page }) => {
  const { writes, requests } = await fixture(page, 'owner', `/calendar?view=week&client=${client.id}`, { savedView: 'listWeek', failFirstWrite: true })
  await expect(page.getByTestId('calendar-masters-week')).toBeVisible()
  const dialog = page.getByRole('dialog', { name: 'Новая запись' })
  await expect(dialog.getByLabel('Клиент')).toHaveValue(client.display_name)
  await expect(dialog.getByLabel('Мастер')).toHaveValue(master.user_id)
  await expect(dialog.getByRole('option', { name: 'Дарья Волкова' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Показать услуги' }).click()
  await expect(dialog.getByRole('button', { name: /Услуга другого салона/ })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /Сеанс/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: /Стрижка · 60 мин/ }).click()
  await expect(dialog.getByText(/Выбранное время недоступно/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Сохранить запись' })).toBeDisabled()
  await dialog.getByRole('button', { name: '09:00', exact: true }).click()
  await dialog.getByRole('button', { name: 'Сохранить запись' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByRole('button', { name: 'Сохранить запись' }).click()
  const success = page.getByRole('dialog', { name: 'Запись создана' })
  await expect(success.getByRole('link', { name: 'Открыть запись' })).toHaveAttribute('href', '/appointments/created-booking')
  await success.getByRole('button', { name: 'В календарь' }).click()
  await expect(page).toHaveURL(/\/calendar\?view=week$/)
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0].body).toMatchObject({ master_id: master.id, client_user_id: client.user_id, starts_at: start })
  expect(requests).toContain(`/v1/clients/id/${client.id}`)
})

test('an admin can open and confirm a pending visit outside the displayed week', async ({ page }) => {
  const { writes } = await fixture(page, 'admin', '/calendar')
  await expect(page.getByTestId('calendar-masters-week')).toBeVisible()
  await page.getByTestId('calendar-new-booking').click()
  await expect(page.getByRole('dialog', { name: 'Новая запись' }).getByLabel('Мастер')).toHaveValue(master.user_id)
  await page.getByRole('dialog', { name: 'Новая запись' }).getByRole('button', { name: 'Закрыть' }).click()
  await expect(page.getByText(queueVisit.service_name, { exact: true })).toHaveCount(0)
  await expect(page.getByTestId('calendar-pending')).toHaveCount(0)
  await page.goto('/calendar?panel=pending')
  await page.getByRole('dialog', { name: 'Ожидают подтверждения' }).getByRole('link').filter({ hasText: queueVisit.service_name }).click()
  await expect(page.getByTestId('open-client-card-before-confirm')).toHaveCount(0)
  await page.getByTestId('confirm-appointment').click()
  await expect(page.getByTestId('appointment-summary').getByText('Подтверждена', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Начать приём' })).toHaveCount(0)
  expect(writes.map((write) => write.path)).toEqual([`/v1/appointments/${queueVisit.id}/confirm`])
  await page.getByRole('link', { name: 'К календарю' }).click()
  await expect(page.getByRole('dialog', { name: 'Ожидают подтверждения' }).getByText('Нет заявок на подтверждение')).toBeVisible()
})

test('an appointment from another branch has no delegated write controls', async ({ page }) => {
  await fixture(page, 'admin', `/appointments/${queueVisit.id}`, { anotherBranch: true })
  await expect(page.getByTestId('appointment-summary')).toBeVisible()
  for (const name of ['Подтвердить запись', 'Отклонить запись', 'Отменить запись', 'Перенести', 'Начать приём']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
  }
})

test('master calendar keeps archive restoration and completed-visit entry', async ({ page }) => {
  const { requests, writes } = await fixture(page, 'owner-master', '/calendar?panel=archive')
  const archive = page.getByRole('dialog', { name: 'Архив записей' })
  await archive.getByRole('link').filter({ hasText: 'Скрытый визит' }).click()
  await page.getByRole('link', { name: 'К календарю' }).click()
  await expect(archive).toBeVisible()
  await archive.getByTestId('appointment-unhide-hidden-visit').click()
  await expect(archive.getByText('Архив пуст')).toBeVisible()
  await archive.getByRole('button', { name: 'Закрыть' }).click()
  const settings = await openCalendarControls(page)
  await settings.getByTestId('calendar-log-visit').click()
  const manual = page.getByRole('dialog', { name: 'Внести завершённый визит' })
  await manual.getByTestId('manual-client').click()
  await manual.getByRole('button', { name: client.display_name }).click()
  await manual.getByTestId('manual-service').click()
  await manual.getByRole('button', { name: /Стрижка · 60 мин/ }).click()
  await manual.getByTestId('manual-submit').click()
  await expect(page.getByRole('dialog', { name: 'Визит внесён' }).getByRole('status')).toHaveText('Завершена')
  expect(writes.find((write) => write.path === '/v1/appointments')?.body).toMatchObject({ source: 'manual_entry', complete_now: true })
  expect(requests).toContain('/v1/appointments/mine?role=master&hidden=1')
})

test('assigned masters can decline a pending booking without bypassing card review', async ({ page }) => {
  const { writes } = await fixture(page, 'master', '/calendar?panel=pending')
  await page.getByRole('dialog', { name: 'Ожидают подтверждения' }).getByRole('link').filter({ hasText: queueVisit.service_name }).click()
  await expect(page.getByTestId('open-client-card-before-confirm')).toBeVisible()
  await expect(page.getByTestId('confirm-appointment-disabled')).toBeDisabled()
  await page.getByRole('button', { name: 'Отклонить запись' }).click()
  const dialog = page.getByRole('dialog', { name: 'Отклонить запись' })
  await dialog.getByLabel('Причина отклонения').fill('Мастер недоступен')
  await dialog.getByRole('button', { name: 'Подтвердить отклонение' }).click()
  await expect(page.getByTestId('appointment-summary').getByText('Отменена мастером', { exact: true })).toBeVisible()
  expect(writes).toEqual([{ path: `/v1/appointments/${queueVisit.id}/reject`, key: undefined, body: { reason: 'Мастер недоступен' } }])
})

test('the legacy client entry splits upcoming visits and history without work controls', async ({ page }) => {
  const { requests } = await fixture(page, 'client', '/appointments')
  await expect(page.getByRole('heading', { name: 'Мои записи' })).toBeVisible()
  await expect(page.getByText(queueVisit.service_name, { exact: false })).toBeVisible()
  await expect(page.getByText(colorVisits[2].service_name, { exact: false })).toHaveCount(0)
  await page.getByText('История', { exact: true }).click()
  await expect(page.getByRole('radio', { name: 'История' })).toBeChecked()
  await expect(page.getByText(colorVisits[2].service_name, { exact: false })).toBeVisible()
  await expect(page.getByText(queueVisit.service_name, { exact: false })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Внести завершённый визит' })).toHaveCount(0)
  expect(requests.filter((req) => req.startsWith('/v1/appointments/mine'))).toEqual(['/v1/appointments/mine?role=client'])
})

test('calendar finds a client without a personal card and requires an explicit selection', async ({ page }) => {
  const { writes, requests } = await fixture(page, 'owner', '/calendar?panel=booking')
  const form = page.getByTestId('calendar-booking-form')
  await page.route(/\/v1\/contacts\/search\?/, async route => {
    const params = new URL(route.request().url()).searchParams
    expect(params.get('q')).toBe('Вик')
    expect(params.get('clients_only')).toBe('true')
    await route.fulfill({ json: { items: [
      { id: 'outside', display_name: 'Виктория', city: 'Красноярск', roles: ['client'] },
      { id: master.user_id, display_name: 'Виктор', roles: ['master', 'client'] },
    ] } })
  })
  const search = form.getByLabel('Клиент')
  await expect(search).toHaveAttribute('type', 'search')
  await search.fill('Вик')
  await expect(form.getByRole('button', { name: 'Виктор', exact: true })).toHaveCount(0)
  await form.getByRole('button', { name: 'Виктория · Красноярск' }).tap()
  await expect(search).toHaveValue('Виктория')
  await form.getByLabel('Услуга').fill('стриж')
  await form.getByRole('button', { name: /Стрижка · 60 мин/ }).tap()
  await form.getByLabel('Дата и время').fill(`${day}T11:00`)
  await form.getByRole('button', { name: 'Сохранить запись' }).click()
  await expect(page.getByRole('dialog', { name: 'Запись создана' })).toBeVisible()
  expect(writes[0].body).toMatchObject({ client_user_id: 'outside', master_id: master.id })
  expect(requests.some(req => req.startsWith('/v1/clients/id/'))).toBe(false)
})

test('calendar booking prioritizes earlier services without offering removed titles', async ({ page }) => {
  await fixture(page, 'master', '/calendar')
  await page.route(/\/v1\/planner\/titles/, async route => {
    expect(new URL(route.request().url()).searchParams.get('service_master_id')).toBe(master.user_id)
    await route.fulfill({ json: { items: ['Удалённая услуга', 'Стрижка'] } })
  })
  await page.getByTestId('calendar-new-booking').click()
  const dialog = page.getByTestId('calendar-booking-form')
  await dialog.getByRole('button', { name: 'Показать услуги' }).tap()
  await expect(dialog.getByText('Удалённая услуга')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /Стрижка · 60 мин · Недавно/ })).toBeVisible()
  await dialog.getByLabel('Услуга').fill('ЖКА')
  await dialog.getByRole('button', { name: /Стрижка · 60 мин · Недавно/ }).tap()
  await expect(dialog.getByLabel('Услуга')).toHaveValue(service.name)
})

test('calendar theme is scoped and previously used titles work on tap and typing', async ({ page }) => {
  await fixture(page, 'owner-master', '/calendar')
  await page.route(/\/v1\/planner\/titles/, route => route.fulfill({ json: { items: ['День обучения', 'Тренировка'] } }))
  const controls = await openCalendarControls(page)
  await controls.getByTestId('calendar-light').click()
  await expect(page.locator('.calendar-shell')).toHaveAttribute('data-calendar-theme', 'light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await controls.getByTestId('calendar-add-block').click()
  const editor = page.getByRole('dialog', { name: /Новое событие/ })
  await editor.getByRole('button', { name: 'Недавние названия' }).tap()
  await editor.getByRole('button', { name: 'День обучения' }).tap()
  const name = editor.getByLabel('Название', { exact: true })
  await expect(name).toHaveValue('День обучения')
  await name.fill('трен')
  await editor.getByRole('button', { name: 'Тренировка' }).tap()
  await expect(name).toHaveValue('Тренировка')
})

test('calendar scroll, swipe and pinch act only on the grid', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Touch sequences use Chromium DevTools input events.')
  await fixture(page, 'master', '/calendar')
  const date = page.getByLabel('Выбрать дату', { exact: true })
  await expect(page.getByTestId('calendar-new-booking')).toBeEnabled()
  await date.fill('2027-01-14')
  const firstDay = page.locator('.fc-timegrid-col[data-date]').first()
  await expect(firstDay).toHaveAttribute('data-date', '2027-01-14')
  const grid = page.locator('.fc-timeGridWeek-view .fc-scroller-liquid-absolute').last()
  const box = (await grid.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: { x: number; y: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints })

  const previous = await grid.evaluate(el => el.scrollTop)
  const direction = previous > 120 ? 1 : -1
  await touch('touchStart', { x, y })
  for (let i = 1; i <= 8; i++) await touch('touchMove', { x, y: y + 12 * i * direction })
  await touch('touchEnd')
  await expect.poll(() => grid.evaluate(el => el.scrollTop)).not.toBe(previous)
  await expect(date).toHaveValue('2027-01-14')
  await touch('touchStart', { x: x + 80, y })
  for (let i = 1; i <= 8; i++) await touch('touchMove', { x: x + 80 - i * 20, y })
  await touch('touchEnd')
  await expect(date).toHaveValue('2027-01-21')
  await expect(firstDay).toHaveAttribute('data-date', '2027-01-21')
  const slot = page.locator('.fc-timegrid-slot-lane').first()
  const oldHeight = (await slot.boundingBox())!.height
  const originalScale = await page.evaluate(() => window.visualViewport?.scale)
  await touch('touchStart', { x, y: y - 40 }, { x, y: y + 40 })
  for (let gap = 45; gap <= 80; gap += 5) await touch('touchMove', { x, y: y - gap }, { x, y: y + gap })
  await touch('touchEnd')
  await expect.poll(async () => (await slot.boundingBox())!.height).toBeGreaterThan(oldHeight * 1.5)
  expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(originalScale)
  await expect(date).toHaveValue('2027-01-21')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await cdp.detach()
})

test('FullCalendar event text meets contrast in dark and light themes', async ({ page }) => {
  await fixture(page, 'master', '/calendar', { existing: true })
  const ids = ['appt:confirmed', 'appt:pending', 'appt:terminal', 'block:planner', 'mode:shift']
  const views: Array<{ view: 'Неделя' | 'Месяц' | 'Список'; selector: string }> = [
    { view: 'Неделя', selector: '.fc-timeGridWeek-view' },
    { view: 'Список', selector: '.fc-listWeek-view' },
  ]
  if (page.viewportSize()!.width >= 600) views.push({ view: 'Месяц', selector: '.fc-dayGridMonth-view' })
  for (const { view, selector } of views) {
    await chooseCalendarView(page, view)
    for (const theme of ['dark', 'light']) {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value }, theme)
      for (const id of ids) {
        const event = page.locator(`${selector} [data-cal-id="${id}"]`)
        await expect(event).toBeVisible()
        const contrast = await event.evaluate((root) => {
          const title = root.querySelector('.calendar-event-card strong')!
          const main = root.querySelector('.fc-event-main') ?? title
          const surface = root.matches('.fc-list-event') ? title.closest('td')! : root
          const ctx = document.createElement('canvas').getContext('2d')!
          const read = (value: string) => {
            ctx.clearRect(0, 0, 1, 1)
            ctx.fillStyle = value
            ctx.fillRect(0, 0, 1, 1)
            const rgba = ctx.getImageData(0, 0, 1, 1).data
            const luminance = Array.from(rgba).slice(0, 3).map((part) => {
              const s = part / 255
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
            }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
            return { luminance, alpha: rgba[3] }
          }
          const color = getComputedStyle(title).color
          const fg = read(color)
          const bg = read(getComputedStyle(surface).backgroundColor)
          return {
            ratio: (Math.max(fg.luminance, bg.luminance) + 0.05) / (Math.min(fg.luminance, bg.luminance) + 0.05),
            alpha: bg.alpha,
            opacity: getComputedStyle(root).opacity,
            consistent: color === getComputedStyle(main).color,
          }
        })
        expect(contrast, `${view}/${theme}/${id}`).toMatchObject({ alpha: 255, opacity: '1', consistent: true })
        expect(contrast.ratio, `${view}/${theme}/${id}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
})
