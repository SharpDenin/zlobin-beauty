import { expect, test, type Page } from '@playwright/test'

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
  { user_id: 'maria', display_name: 'Мария Кузнецова', branch_id: branches[0].id },
  { user_id: 'polina', display_name: 'Полина Орлова', branch_id: branches[0].id },
  { user_id: 'daria', display_name: 'Дарья Волкова', branch_id: branches[1].id },
]
const visits = [
  { id: 'cut', master: masters[0], service: 'Стрижка и укладка', status: 'confirmed', start: '09:30', end: '10:30' },
  { id: 'color', master: masters[1], service: 'Тонирование', status: 'pending_confirmation', start: '10:00', end: '12:00' },
  { id: 'style', master: masters[0], service: 'Уход для волос', status: 'confirmed', start: '11:30', end: '12:30' },
].map(({ id, master, service, status, start, end }) => ({
  id, status, service_name: service, master_user_id: master.user_id, branch_id: master.branch_id,
  starts_at: `2027-01-13T${start}:00+07:00`, ends_at: `2027-01-13T${end}:00+07:00`,
  location_name: branches[0].name, location_timezone: branches[0].timezone, booking_mode: 'flexible',
}))

test.use({ serviceWorkers: 'block' })

async function openOwnerCalendar(page: Page) {
  const token = `preview.${Buffer.from(JSON.stringify({ exp: 2_000_000_000 })).toString('base64url')}.fixture`
  await page.clock.setFixedTime(new Date('2027-01-13T04:30:00Z'))
  await page.addInitScript(({ user, token }) => {
    localStorage.setItem('zb.auth', JSON.stringify({ accessToken: token, refreshToken: token, user }))
    localStorage.setItem('zb.theme', 'dark')
    localStorage.setItem('zb.wallpaper.active-user', user.id)
    localStorage.setItem(`zb.wallpaper.${user.id}.bg`, 'mist-canyon')
  }, { user: owner, token })
  await page.route(/\/v1\//, async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    let json: unknown = { items: [] }
    if (path === '/v1/auth/me') json = owner
    else if (path === '/v1/me/master') json = { master: {}, services: [] }
    else if (path === '/v1/organizations/mine') json = { items: [{ organization: org, roles: ['owner'], branches }] }
    else if (path === '/v1/me/preferences') json = { preferences: {} }
    else if (path === `/v1/organizations/${org.id}/staff`) {
      json = { items: masters.map(({ user_id }) => ({ user_id, role: 'master', status: 'active' })) }
    } else if (path.startsWith('/v1/masters/')) {
      json = { master: masters.find((m) => path === `/v1/masters/${m.user_id}`), services: [] }
    } else if (path === '/v1/calendar/appointments') {
      json = { items: visits.filter((v) => v.branch_id === url.searchParams.get('branch_id')) }
    } else if (path.endsWith('/working-hours')) {
      json = { items: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1200 })) }
    }
    await route.fulfill({ json })
  })
  await page.goto('/calendar')
}

test('calendar fills the workspace with a compact toolbar and separate menus', async ({ page }, info) => {
  const { width, height } = page.viewportSize()!
  const mobile = width < 768
  await openOwnerCalendar(page)
  await expect(page.getByRole('heading', { name: 'Календарь салона' })).toBeVisible()

  const views = page.getByTestId('calendar-view-tabs')
  await views.getByRole('button', { name: 'День', exact: true }).click()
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
  const masterFilter = page.getByTestId('calendar-owner-master-filter-trigger')
  const settings = page.getByTestId('calendar-open-settings')
  const dateNav = page.getByRole('group', { name: 'Навигация по дате' })
  await expect(branch).toHaveValue(branches[0].id)
  await expect(page.getByRole('combobox', { name: 'Филиал', exact: true })).toHaveCount(1)
  for (const control of [branch, masterFilter, settings, dateNav, views]) {
    await expect(control).toBeInViewport({ ratio: 1 })
  }
  if (!mobile) expect((await branch.boundingBox())!.width).toBeLessThanOrEqual(216)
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

  const originalWidth = (await day.boundingBox())!.width
  const nav = page.getByRole('navigation', { name: 'Разделы приложения' })
  const openSidebar = page.getByRole('button', { name: 'Открыть боковое меню' })
  if (mobile) {
    await openSidebar.press('Enter')
    const drawer = page.getByRole('dialog', { name: 'Боковое меню' })
    await expect(drawer.getByRole('link', { name: 'Расписание' })).toHaveAttribute('aria-current', 'page')
    expect((await day.boundingBox())!.width).toBeCloseTo(originalWidth)
    if (process.env.SALONIX_SCREENSHOTS === '1') {
      await page.screenshot({ path: info.outputPath('side-menu.png'), animations: 'disabled' })
    }
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(openSidebar).toBeFocused()
  } else {
    await expect(nav.getByRole('link', { name: 'Расписание' })).toHaveAttribute('aria-current', 'page')
    await page.getByRole('button', { name: 'Свернуть боковое меню' }).click()
    await expect(nav).toHaveCount(0)
    await expect(page.locator('.sidenav')).toHaveAttribute('inert', '')
    await expect.poll(async () => (await day.boundingBox())!.width).toBeGreaterThan(originalWidth + 120)
    await openSidebar.click()
    await expect(nav).toBeVisible()
    await expect.poll(async () => Math.abs((await day.boundingBox())!.width - originalWidth)).toBeLessThan(1)
  }
  await page.getByRole('button', { name: 'Открыть меню', exact: true }).click()
  const menu = page.getByRole('dialog', { name: 'Меню', exact: true })
  await expect(menu.getByTestId('menu-edit-order')).toBeVisible()
  await menu.getByRole('button', { name: 'Закрыть' }).click()
  await expect(menu).toBeHidden()

  const dateInput = dateNav.getByLabel('Выбрать дату')
  await expect(dateInput).toHaveValue('2027-01-13')
  await dateNav.getByRole('button', { name: 'Вперёд' }).click()
  await expect(day.getByRole('grid')).toHaveAccessibleName('Расписание мастеров на 2027-01-14')
  await dateNav.getByRole('button', { name: 'Сегодня' }).click()
  await expect(dateInput).toHaveValue('2027-01-13')
  await views.getByRole('button', { name: 'Неделя' }).click()
  const week = page.getByTestId('calendar-masters-week')
  await expect(week.getByTestId('calendar-week-col-maria')).toBeVisible()
  await dateNav.getByRole('button', { name: 'Вперёд' }).click()
  await expect(dateInput).toHaveValue('2027-01-20')
  await views.getByRole('button', { name: 'Месяц' }).click()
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
  await views.getByRole('button', { name: 'День', exact: true }).click()
  await expect(day.getByRole('grid')).toHaveAccessibleName('Расписание мастеров на 2027-02-05')

  await branch.selectOption(branches[1].id)
  await expect(day.getByTestId('calendar-master-open-daria')).toBeVisible()
  await expect(day.getByTestId('calendar-master-open-maria')).toHaveCount(0)
  await masterFilter.click()
  const panel = page.getByRole('group', { name: 'Фильтр мастеров' })
  await expect(panel).toBeInViewport({ ratio: 1 })
  await expect(panel.getByLabel('Мария Кузнецова')).toHaveCount(0)
  await panel.getByLabel('Дарья Волкова').click()
  await page.keyboard.press('Escape')
  await expect(masterFilter).toHaveText('Дарья Волкова')
  await expect(masterFilter).toBeFocused()
  await settings.click()
  await expect(page.getByTestId('calendar-branch-timezone')).toContainText(branches[1].timezone)
  await page.getByTestId('settings-open-schedule').click()
  await expect(page.getByTestId('schedule-editor')).toHaveAttribute('data-schedule-target', 'daria')
})
