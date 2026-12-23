import { expect, test, type Page } from './helpers/mobile-app'
import { chooseCalendarView, openCalendarControls } from './helpers/calendar'

const owner = {
  id: 'preview-owner', email: 'owner@example.test', display_name: 'Анна Смирнова',
  city: 'Красноярск', roles: ['master', 'salon_owner'], status: 'active', email_verified: true,
}
const org = { id: 'preview-salon', name: 'Студия Salon-X', type: 'salon', city: owner.city, status: 'active' }
const branches = [
  { id: 'central', name: 'Студия в центре', city: owner.city, timezone: 'Asia/Krasnoyarsk', organization_id: org.id },
  { id: 'north', name: 'Студия на Севере', city: 'Москва', timezone: 'Europe/Moscow', organization_id: org.id },
]
const masters = [
  { id: 'maria-profile', user_id: 'maria', display_name: 'Мария Кузнецова', branch_id: branches[0].id },
  { id: 'polina-profile', user_id: 'polina', display_name: 'Полина Орлова', branch_id: branches[0].id },
  { id: 'daria-profile', user_id: 'daria', display_name: 'Дарья Волкова', branch_id: branches[1].id },
]
const visits = [
  { id: 'cut', master: masters[0], service: 'Стрижка и укладка', status: 'confirmed', start: '09:30', end: '10:30' },
  { id: 'color', master: masters[1], service: 'Тонирование', status: 'pending_confirmation', start: '10:00', end: '12:00' },
  { id: 'style', master: masters[0], service: 'Уход для волос', status: 'confirmed', start: '11:30', end: '12:30' },
  { id: 'north-style', master: masters[2], service: 'Укладка в северном филиале', status: 'confirmed', start: '13:00', end: '14:00' },
].map(({ id, master, service, status, start, end }) => ({
  id, status, service_name: service, master_user_id: master.user_id, branch_id: master.branch_id,
  starts_at: `2027-01-13T${start}:00+07:00`, ends_at: `2027-01-13T${end}:00+07:00`,
  location_name: branches.find((b) => b.id === master.branch_id)!.name,
  location_timezone: branches.find((b) => b.id === master.branch_id)!.timezone,
  booking_mode: 'flexible',
}))
const personalVisit = {
  ...visits[0], id: 'my-visit', master_user_id: owner.id, service_name: 'Моя запись в центре',
  starts_at: '2027-01-13T11:00:00+07:00', ends_at: '2027-01-13T12:00:00+07:00',
}
const personalBlock = {
  id: 'my-block', owner_user_id: owner.id, title: 'Мой вечерний блок', category: 'personal',
  starts_at: '2027-01-13T20:30:00+07:00', ends_at: '2027-01-13T21:00:00+07:00',
}
const staffBlock = {
  ...personalBlock, id: 'staff-block', owner_user_id: masters[2].user_id, title: 'Блок другого мастера',
  starts_at: '2027-01-13T10:00:00+03:00', ends_at: '2027-01-13T11:00:00+03:00',
}

test.use({ serviceWorkers: 'block' })

async function openOwnerCalendar(page: Page, { alsoMaster = true, selfHours = true, asEmployee = false, salon = false, ownerExpired = false } = {}) {
  const user = alsoMaster ? owner : { ...owner, roles: ['client'] }
  const otherOrg = { ...org, id: 'other-salon', name: 'Другой салон' }
  const requests: string[] = []
  const token = `preview.${Buffer.from(JSON.stringify({ exp: 2_000_000_000 })).toString('base64url')}.fixture`
  await page.clock.setFixedTime(new Date('2027-01-13T04:30:00Z'))
  await page.addInitScript(({ user, token, orgId }) => {
    localStorage.setItem('zb.auth', JSON.stringify({ accessToken: token, refreshToken: token, user }))
    localStorage.setItem('zb.theme', 'dark')
    localStorage.setItem('zb.wallpaper.active-user', user.id)
    localStorage.setItem(`zb.wallpaper.${user.id}.bg`, 'mist-canyon')
    if (orgId) localStorage.setItem('sx.selectedOrg', orgId)
  }, { user, token, orgId: asEmployee ? otherOrg.id : '' })
  await page.route(/\/v1\//, async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    requests.push(path + url.search)
    let json: unknown = { items: [] }
    if (path === '/v1/auth/me') json = user
    else if (path === '/v1/me/master') {
      json = { master: alsoMaster ? { id: 'owner-profile', branch_id: branches[0].id, organization_id: org.id } : {}, services: [] }
    } else if (path === '/v1/organizations/mine') {
      json = { items: [
        { organization: org, roles: [ownerExpired ? 'master' : 'owner'], branches },
        ...(asEmployee ? [{ organization: otherOrg, roles: ['master'], branches: [] }] : []),
      ] }
    }
    else if (path === '/v1/me/preferences') json = { preferences: {} }
    else if (path === `/v1/organizations/${org.id}/staff`) {
      json = { items: masters.map(({ user_id }) => ({ user_id, role: 'master', status: 'active' })) }
    } else if (path.startsWith('/v1/masters/')) {
      const master = masters.find((m) => path === `/v1/masters/${m.user_id}`)
      json = { master: master ? { ...master, organization_id: org.id, published: true } : { display_name: owner.display_name }, services: [] }
    } else if (path === '/v1/calendar/appointments') {
      json = { items: visits.filter((v) => v.branch_id === url.searchParams.get('branch_id')) }
    } else if (path === '/v1/appointments/mine' && url.searchParams.get('role') === 'master') {
      json = { items: [personalVisit] }
    } else if (path === '/v1/planner/blocks') {
      json = route.request().method() === 'POST'
        ? { id: 'created-block' }
        : { items: url.searchParams.has('organization_id') ? [staffBlock] : [personalBlock] }
    } else if (path.endsWith('/working-hours')) {
      if (selfHours || path.startsWith('/v1/calendar/')) {
        json = { items: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1200 })) }
      }
    }
    await route.fulfill({ json })
  })
  await page.goto(salon ? '/calendar?scope=salon' : '/calendar', { waitUntil: 'domcontentloaded' })
  return requests
}

test('calendar fills the workspace with a compact toolbar and separate menus', async ({ page }, info) => {
  const { width, height } = page.viewportSize()!
  const mobile = width < 768
  await openOwnerCalendar(page, { salon: true })
  await expect(page.getByRole('heading', { name: 'Календарь салона' })).toBeVisible()
  await expect(page.getByTestId('calendar-settings')).toHaveCount(0)

  await chooseCalendarView(page, 'День')
  const day = page.getByTestId('calendar-masters-day')
  await expect(day.getByTestId('calendar-master-open-maria')).toBeVisible()
  await expect(day.getByText('Стрижка и укладка', { exact: true })).toBeInViewport()
  const secondEvent = day.locator('.cal-masters-event-shell').filter({ hasText: 'Уход для волос' })
  const startSlot = day.getByRole('button', { name: 'Свободный слот 11:30, Мария Кузнецова' })
  await expect(startSlot).toBeDisabled()
  expect(Math.abs((await secondEvent.boundingBox())!.y - (await startSlot.boundingBox())!.y)).toBeLessThan(2)
  expect(await day.getByRole('button', { name: /Тонирование/ }).evaluate((event) => {
    const style = getComputedStyle(event)
    return style.getPropertyValue('--cal-event-accent').trim() === style.getPropertyValue('--color-warning').trim()
  })).toBe(true)
  expect((await day.boundingBox())!.height).toBeGreaterThan(height / 2)
  await expect(day).not.toHaveCSS('border-radius', '0px')

  const branch = page.getByTestId('calendar-branch-switcher')
  const masterFilter = page.getByTestId('calendar-owner-master-filter')
  const settings = page.getByTestId('calendar-open-settings')
  const dateNav = page.getByRole('group', { name: 'Навигация по дате' })
  for (const control of [settings, dateNav, dateNav.getByLabel('Выбрать дату'), page.getByRole('button', { name: '+ Запись', exact: true })]) {
    await expect(control).toBeInViewport({ ratio: 1 })
  }
  const periodFits = await dateNav.getByTestId('calendar-period').evaluate((label) => label.scrollWidth <= label.clientWidth + 1)
  expect(periodFits).toBe(true)
  expect((await page.locator('.calendar-chrome').boundingBox())!.height).toBeLessThanOrEqual(64)
  await expect(branch).toHaveCount(0)
  await expect(masterFilter).toHaveCount(0)
  await expect(page.getByTestId('calendar-view-tabs')).toHaveCount(0)
  await expect(page.getByTestId('calendar-settings')).toHaveCount(0)
  await expect(page.getByTestId('settings-open-schedule')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

  // The wallpaper accent must also reach controls on mobile, not just :root.
  await expect.poll(() => settings.evaluate((button) => {
    const accent = document.documentElement.style.getPropertyValue('--color-primary').trim()
    return !!accent && accent === getComputedStyle(button).getPropertyValue('--color-primary').trim()
      && getComputedStyle(document.body, '::before').backgroundImage.includes('mist-canyon.jpg')
  })).toBe(true)
  if (process.env.SALONIX_SCREENSHOTS === '1') {
    await page.screenshot({ path: info.outputPath('calendar.png'), animations: 'disabled' })
  }

  const dayBox = (await day.boundingBox())!
  const controls = await openCalendarControls(page)
  await expect(settings).toHaveAttribute('aria-expanded', 'true')
  await expect(branch).toHaveValue(branches[0].id)
  await expect(masterFilter.getByTestId('calendar-owner-master-all')).toHaveAttribute('aria-pressed', 'true')
  await expect(controls.locator('.calendar-controls-panel')).toBeInViewport({ ratio: 1 })
  const choices = controls.getByTestId('calendar-perspective').getByRole('button')
  const views = controls.getByTestId('calendar-view-tabs').getByRole('button')
  for (const button of [...await choices.all(), ...await views.all()]) {
    await expect(button).toBeInViewport({ ratio: 1 })
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(mobile ? 44 : 36)
  }
  expect((await controls.locator('.calendar-controls-panel').boundingBox())!.y).toBeCloseTo(0)
  expect((await day.boundingBox())!.height).toBeCloseTo(dayBox.height)
  expect((await day.boundingBox())!.y).toBeCloseTo(dayBox.y)
  if (process.env.SALONIX_SCREENSHOTS === '1') {
    await page.screenshot({ path: info.outputPath('calendar-controls.png'), animations: 'disabled' })
  }
  await page.goBack()
  await expect(controls).toBeHidden()
  await expect(settings).toBeFocused()

  const originalWidth = (await day.boundingBox())!.width
  const nav = page.getByRole('navigation', { name: 'Разделы приложения' })
  const openSidebar = page.getByRole('button', { name: 'Открыть боковое меню' })
  if (mobile) {
    await openSidebar.press('Enter')
    const drawer = page.getByRole('dialog', { name: 'Боковое меню' })
    await expect(drawer.getByRole('link', { name: /^(Календарь|Расписание)$/ })).toHaveAttribute('aria-current', 'page')
    expect((await day.boundingBox())!.width).toBeCloseTo(originalWidth)
    if (process.env.SALONIX_SCREENSHOTS === '1') {
      await page.screenshot({ path: info.outputPath('side-menu.png'), animations: 'disabled' })
    }
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(openSidebar).toBeFocused()
  } else {
    await expect(nav.getByRole('link', { name: /^(Календарь|Расписание)$/ })).toHaveAttribute('aria-current', 'page')
    await page.getByRole('button', { name: 'Свернуть боковое меню' }).click()
    await expect(nav).toHaveCount(0)
    await expect(page.locator('.sidenav')).toHaveAttribute('inert', '')
    await expect.poll(async () => (await day.boundingBox())!.width).toBeGreaterThan(originalWidth + 120)
    await openSidebar.click()
    await expect(nav).toBeVisible()
    await expect.poll(async () => Math.abs((await day.boundingBox())!.width - originalWidth)).toBeLessThan(1)
  }
  // The new shell has one sidebar. Reopening it must keep the active branch
  // and display the home link independently of calendar controls.
  if (mobile) await openSidebar.click()
  const menu = mobile ? page.getByRole('dialog', { name: 'Боковое меню' }) : page.locator('.sidenav')
  await expect(menu.getByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/')
  await expect(menu.getByTestId('chain-branch-switcher')).toHaveValue(branches[0].id)
  await expect(controls).toBeHidden()
  if (mobile) {
    await menu.getByRole('button', { name: 'Свернуть боковое меню' }).click()
    await expect(menu).toBeHidden()
  }

  const dateInput = dateNav.getByLabel('Выбрать дату')
  await expect(dateInput).toHaveValue('2027-01-13')
  await dateNav.getByRole('button', { name: 'Вперёд' }).click()
  await expect(day.getByRole('grid')).toHaveAccessibleName('Расписание мастеров на 2027-01-14')
  await dateNav.getByRole('button', { name: 'Сегодня' }).click()
  await expect(dateInput).toHaveValue('2027-01-13')
  await chooseCalendarView(page, 'Неделя')
  const week = page.getByTestId('calendar-masters-week')
  await expect(week.getByTestId('calendar-week-col-maria')).toBeVisible()
  await dateNav.getByRole('button', { name: 'Вперёд' }).click()
  await expect(dateInput).toHaveValue('2027-01-20')
  await chooseCalendarView(page, 'Месяц')
  const month = page.locator('.cal-mobile--month, .fc-dayGridMonth-view')
  await expect(month).toBeVisible()
  await expect(page.locator('.fc-toolbar')).toHaveCount(0)
  if (!mobile) {
    const monthWidth = (await month.boundingBox())!.width
    await page.getByRole('button', { name: 'Свернуть боковое меню' }).click()
    await expect.poll(async () => (await month.boundingBox())!.width).toBeGreaterThan(monthWidth + 120)
    await openSidebar.click()
  }
  await dateInput.fill('2027-02-05')
  await expect(page.getByTestId('calendar-period')).toContainText('февраль')
  await chooseCalendarView(page, 'День')
  await expect(day.getByRole('grid')).toHaveAccessibleName('Расписание мастеров на 2027-02-05')

  await openCalendarControls(page)
  await branch.selectOption(branches[1].id)
  await expect(page.getByTestId('calendar-branch-timezone')).toContainText(branches[1].timezone)
  await expect(masterFilter.getByLabel('Мария Кузнецова')).toHaveCount(0)
  await masterFilter.getByLabel('Дарья Волкова').check()
  await expect(controls.getByRole('link', { name: 'Профиль мастера' })).toHaveAttribute('href', '/masters/daria')
  await page.keyboard.press('Escape')
  await expect(controls).toBeHidden()
  await expect(settings).toBeFocused()
  await expect(day.getByTestId('calendar-master-open-daria')).toBeVisible()
  await expect(day.getByTestId('calendar-master-open-maria')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Дарья Волкова', exact: true })).toBeVisible()
  await openCalendarControls(page)
  await expect(masterFilter.getByLabel('Дарья Волкова')).toBeChecked()
  await page.getByTestId('settings-open-schedule').click()
  await expect(page.getByTestId('schedule-editor')).toHaveAttribute('data-schedule-target', 'daria')
})

test('master column opens only that master and keeps the selected week', async ({ page }) => {
  await openOwnerCalendar(page, { salon: true })
  await chooseCalendarView(page, 'Неделя')
  const board = page.getByTestId('calendar-masters-week')
  const date = page.getByLabel('Выбрать дату', { exact: true })
  await page.getByRole('button', { name: 'Вперёд', exact: true }).click()
  await expect(date).toHaveValue('2027-01-20')
  await board.getByRole('button', { name: 'Открыть календарь мастера Мария Кузнецова' }).click()
  await expect(board.getByTestId('calendar-week-col-polina')).toHaveCount(0)
  await expect(board.getByTestId('calendar-week-col-maria')).toBeVisible()
  await expect(page).toHaveURL(/\/calendar\?scope=salon$/)
  await expect(date).toHaveValue('2027-01-20')

  const controls = await openCalendarControls(page)
  await expect(controls.getByTestId('calendar-owner-master-maria')).toBeChecked()
  await expect(controls.getByTestId('calendar-owner-master-polina')).not.toBeChecked()
  await chooseCalendarView(page, 'Список')
  await page.getByRole('button', { name: 'Сегодня', exact: true }).click()
  const list = page.locator('.fc-listWeek-view')
  await expect(list.getByText('Стрижка и укладка', { exact: true })).toBeVisible()
  await expect(list.getByText('Тонирование', { exact: true })).toHaveCount(0)

  await openCalendarControls(page)
  await controls.getByTestId('calendar-owner-master-polina').check()
  await expect(controls.getByTestId('settings-open-schedule')).toBeDisabled()
  await controls.getByTestId('calendar-owner-master-all').click()
  await chooseCalendarView(page, 'Неделя')
  await expect(board.getByTestId('calendar-week-col-polina')).toBeVisible()
})

test('owner can use their personal schedule and events without clearing the salon filter', async ({ page }) => {
  const requests = await openOwnerCalendar(page, { selfHours: false })
  await expect(page.getByRole('heading', { name: 'Мой календарь', exact: true })).toBeVisible()
  await chooseCalendarView(page, 'День')
  const controls = await openCalendarControls(page)
  await controls.getByRole('button', { name: 'Календарь салона', exact: true }).click()
  await controls.getByTestId('calendar-branch-switcher').selectOption(branches[1].id)
  await controls.getByTestId('calendar-owner-master-daria').check()
  await controls.getByRole('button', { name: 'Закрыть' }).click()
  const board = page.getByTestId('calendar-masters-day')
  const personalStaffBlock = board.getByRole('button', { name: /Блок другого мастера/ })
  await expect(personalStaffBlock).toBeVisible()
  await expect(personalStaffBlock.locator('..').getByRole('separator')).toHaveCount(0)
  await personalStaffBlock.click()
  // The dialog uses its visible title, including the category on mobile.
  const detail = page.getByRole('dialog', { name: /Событие планера$/ })
  await expect(detail.getByRole('heading', { name: 'Событие планера', exact: true })).toBeVisible()
  await expect(detail.getByText('Событие только для просмотра.')).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Удалить событие' })).toHaveCount(0)
  await detail.getByRole('button', { name: 'Закрыть', exact: true }).click()

  await openCalendarControls(page)
  await controls.getByRole('button', { name: 'Мой календарь', exact: true }).click()
  await expect(controls.getByTestId('calendar-branch-switcher')).toHaveCount(0)
  await expect(controls.getByTestId('calendar-owner-master-filter')).toHaveCount(0)
  await controls.getByRole('button', { name: 'Закрыть' }).click()
  await expect(page.getByRole('heading', { name: 'Мой календарь', exact: true })).toBeVisible()
  await expect(page.getByLabel('Выбрать дату', { exact: true })).toHaveValue('2027-01-13')
  await expect(page.getByText('Моя запись в центре', { exact: true })).toBeVisible()
  await expect(page.getByText('Мой вечерний блок', { exact: true })).toBeVisible()
  await expect(page.getByText('Блок другого мастера', { exact: true })).toHaveCount(0)
  expect(requests.some((url) => url.startsWith('/v1/appointments/mine?role=master') && !url.includes('branch_id'))).toBe(true)
  expect(requests.some((url) => url.startsWith('/v1/planner/blocks?') && !url.includes('organization_id'))).toBe(true)

  await openCalendarControls(page)
  await controls.getByTestId('calendar-add-block').click()
  const editor = page.getByRole('dialog', { name: /Новое событие/ })
  await editor.getByLabel('Название').fill('Личное событие')
  await editor.getByLabel('Начало', { exact: true }).fill('2027-01-13T16:00')
  await editor.getByLabel('Конец', { exact: true }).fill('2027-01-13T17:00')
  const [request] = await Promise.all([
    page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/v1/planner/blocks')),
    editor.getByRole('button', { name: 'Добавить в календарь' }).click(),
  ])
  expect(request.postDataJSON()).toEqual(expect.objectContaining({
    title: 'Личное событие', timezone: 'Asia/Krasnoyarsk', starts_at: '2027-01-13T09:00:00.000Z',
  }))
  expect(request.postDataJSON()).not.toHaveProperty('organization_id')
  expect(request.postDataJSON()).not.toHaveProperty('owner_user_id')

  await openCalendarControls(page)
  await controls.getByTestId('settings-open-schedule').click()
  await expect(page.getByTestId('schedule-editor')).toHaveAttribute('data-schedule-target', 'self')
  await page.getByRole('dialog', { name: /Установка графика/ }).getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(page).toHaveURL(/\/calendar$/)

  await openCalendarControls(page)
  await controls.getByRole('button', { name: 'Календарь салона', exact: true }).click()
  await expect(controls.getByTestId('calendar-branch-switcher')).toHaveValue(branches[1].id)
  await expect(controls.getByTestId('calendar-owner-master-daria')).toBeChecked()
  await controls.getByRole('button', { name: 'Закрыть' }).click()
  await expect(board.getByTestId('calendar-master-open-daria')).toBeVisible()
  await expect(page.getByText('Моя запись в центре', { exact: true })).toHaveCount(0)
})

test('mobile day scrolls to the current time without scrolling the surrounding page', async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 600, 'Day list is used on compact screens')
  await openOwnerCalendar(page)
  await chooseCalendarView(page, 'День')
  const marker = page.getByTestId('calendar-now-marker')
  await expect(marker).toBeInViewport()
  await expect.poll(() => marker.evaluate(node => {
    const pane = node.closest('.cal-mobile-body')!
    return Math.round(node.getBoundingClientRect().top - pane.getBoundingClientRect().top)
  })).toBe(96)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
})

test('owner without master access has a salon calendar but no personal mode', async ({ page }) => {
  const requests = await openOwnerCalendar(page, { alsoMaster: false })
  await expect(page.getByRole('heading', { name: 'Календарь салона', exact: true })).toBeVisible()
  await chooseCalendarView(page, 'День')
  await expect(page.getByTestId('calendar-master-open-maria')).toBeVisible()
  const controls = await openCalendarControls(page)
  await expect(controls.getByTestId('calendar-perspective')).toHaveCount(0)
  await expect(controls.getByTestId('settings-open-schedule')).toBeDisabled()
  expect(requests.some((url) => url.startsWith('/v1/appointments/mine?role=master'))).toBe(false)
})

test('a stale employee organization cannot be opened as a managed calendar', async ({ page }) => {
  const requests = await openOwnerCalendar(page, { asEmployee: true, salon: true })
  await expect(page.getByTestId('calendar-week-col-maria')).toBeVisible()
  const controls = await openCalendarControls(page)
  await expect(controls.getByTestId('calendar-branch-switcher')).toHaveValue(branches[0].id)
  expect(requests.some(url => url.includes('organization_id=preview-salon') && url.startsWith('/v1/calendar/'))).toBe(true)
  expect(requests.some(url => url.includes('organization_id=other-salon') && url.startsWith('/v1/calendar/'))).toBe(false)
})

test('the owner claim alone cannot expose a managed calendar after membership changes', async ({ page }) => {
  const requests = await openOwnerCalendar(page, { asEmployee: true, salon: true, ownerExpired: true })
  await chooseCalendarView(page, 'День')
  await expect(page.getByText('Моя запись в центре', { exact: true })).toBeVisible()
  const controls = await openCalendarControls(page)
  await expect(controls.getByTestId('calendar-perspective')).toHaveCount(0)
  await expect(controls.getByTestId('calendar-owner-master-filter')).toHaveCount(0)
  expect(requests.some(url => url.startsWith('/v1/calendar/'))).toBe(false)
})
