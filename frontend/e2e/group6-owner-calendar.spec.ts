import { test, expect, type Page } from '@playwright/test'
import { chooseCalendarView, openCalendarControls } from './helpers/calendar'

const api = process.env.VITE_API_BASE_URL ?? 'http://localhost:8090'
const password = process.env.SEED_PASSWORD ?? 'Password123!'

const VIEWPORTS = ['phone-360', 'phone-390', 'phone-430', 'desktop-1280'] as const

async function apiHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${api}/healthz`, { signal: AbortSignal.timeout(4000) })
    return res.ok
  } catch {
    return false
  }
}

async function apiLogin(email: string) {
  const res = await fetch(`${api}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  expect(res.ok, `login ${email} → ${res.status}`).toBeTruthy()
  return (await res.json()) as { access_token: string; refresh_token?: string; user: { id: string } }
}

async function loginViaStorage(page: Page, email: string, path = '/') {
  const session = await apiLogin(email)
  await page.addInitScript((auth) => {
    localStorage.setItem(
      'zb.auth',
      JSON.stringify({
        accessToken: auth.access_token,
        refreshToken: auth.refresh_token ?? '',
      }),
    )
  }, session)
  await page.goto(path)
}

async function dismissBlockingOverlays(page: Page) {
  for (let i = 0; i < 4; i++) {
    const overlay = page.locator('[data-overlay="true"]')
    if ((await overlay.count()) === 0) break
    const gotIt = page.getByRole('button', { name: 'Понятно' })
    if (await gotIt.isVisible().catch(() => false)) {
      await gotIt.click()
      await page.waitForTimeout(150)
      continue
    }
    const close = page.getByRole('button', { name: 'Закрыть' }).last()
    if (await close.isVisible().catch(() => false)) {
      await close.click()
      await page.waitForTimeout(150)
      continue
    }
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
  }
}

async function assertNoPageOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement
    return doc.scrollWidth - doc.clientWidth
  })
  expect(overflow).toBeLessThanOrEqual(1)
}

async function ensureBranch(page: Page) {
  const pick = page.getByTestId('calendar-pick-branch')
  if (!(await pick.isVisible())) return
  await pick.click()
  const controls = await openCalendarControls(page)
  await controls.getByTestId('calendar-branch-switcher').selectOption({ index: 1 })
  await controls.getByRole('button', { name: 'Закрыть' }).click()
}

test.describe('Group 6 owner calendar', () => {
  test('owner boards, individual master calendar and separate profile', async ({ page }, info) => {
    test.skip(!VIEWPORTS.includes(info.project.name as typeof VIEWPORTS[number]), 'target viewports')
    if (!(await apiHealthy())) test.skip(true, `API unhealthy at ${api}`)

    await loginViaStorage(page, 'admin1@demo.local', '/calendar')
    await dismissBlockingOverlays(page)
    await expect(page.getByTestId('calendar-view-tabs')).toHaveCount(0)
    await expect(page.getByTestId('calendar-owner-master-filter')).toHaveCount(0)
    await expect(page.getByTestId('calendar-open-settings')).toBeVisible()
    await expect(page.getByTestId('settings-open-schedule')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '+ Запись', exact: true })).toBeVisible()

    // Day board (owner multi-master) remains available from the view menu.
    await chooseCalendarView(page, 'День')
    await expect(page.getByTestId('calendar-masters-day').or(page.getByTestId('calendar-pick-branch'))).toBeVisible({
      timeout: 15_000,
    })
    await assertNoPageOverflow(page)

    await ensureBranch(page)

    await expect(page.getByTestId('calendar-masters-day')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('calendar-period')).toBeVisible()
    await expect(page.getByTestId('calendar-owner-today')).toBeVisible()

    // Master filter — all masters
    const controls = await openCalendarControls(page)
    await expect(controls.getByTestId('calendar-owner-master-all')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')

    // Week board
    await chooseCalendarView(page, 'Неделя')
    await expect(page.getByTestId('calendar-masters-week')).toBeVisible({ timeout: 15_000 })
    await assertNoPageOverflow(page)

    // Month keeps FC / mobile month (not multi-col week board)
    await chooseCalendarView(page, 'Месяц')
    await expect(page.getByTestId('calendar-masters-week')).toHaveCount(0)
    await assertNoPageOverflow(page)

    // Back to day — open one master's calendar, then visit the profile separately.
    await chooseCalendarView(page, 'День')
    await expect(page.getByTestId('calendar-masters-day')).toBeVisible({ timeout: 15_000 })
    const buttons = page.locator('[data-testid^="calendar-master-open-"]')
    const n = await buttons.count()
    let target = buttons.first()
    for (let i = 0; i < n; i++) {
      const label = (await buttons.nth(i).getAttribute('aria-label')) ?? ''
      if (label && !label.endsWith(' Мастер')) {
        target = buttons.nth(i)
        break
      }
    }
    if (n > 0) {
      const testId = await target.getAttribute('data-testid')
      const masterId = testId?.replace('calendar-master-open-', '') ?? ''
      await target.scrollIntoViewIfNeeded()
      await target.click({ force: true })
      await expect(buttons).toHaveCount(1)
      await expect(page).toHaveURL(/\/calendar$/)
      await openCalendarControls(page)
      await controls.getByRole('link', { name: 'Профиль мастера' }).click()
      await expect(page).toHaveURL(new RegExp(`/masters/${masterId}`), { timeout: 15_000 })
    }
  })

  test('owner schedule targeting requires single master; targets that master', async ({ page }, info) => {
    test.skip(!VIEWPORTS.includes(info.project.name as typeof VIEWPORTS[number]), 'target viewports')
    if (!(await apiHealthy())) test.skip(true, `API unhealthy at ${api}`)

    await loginViaStorage(page, 'admin1@demo.local', '/calendar')
    await dismissBlockingOverlays(page)
    await chooseCalendarView(page, 'День')
    await expect(page.getByTestId('calendar-masters-day').or(page.getByTestId('calendar-pick-branch'))).toBeVisible({
      timeout: 20_000,
    })
    await ensureBranch(page)
    await expect(page.getByTestId('calendar-masters-day')).toBeVisible({ timeout: 15_000 })

    // «Все мастера» — do not open ScheduleEditor as current user
    const controls = await openCalendarControls(page)
    const schedule = controls.getByTestId('settings-open-schedule')
    await expect(schedule).toBeDisabled()
    await expect(page.getByTestId('schedule-editor')).toHaveCount(0)

    const masterInputs = controls.getByTestId('calendar-owner-master-filter').getByRole('checkbox')
    await expect(masterInputs.first()).toBeVisible()
    const masterCount = await masterInputs.count()
    const masterId = ((await masterInputs.first().getAttribute('data-testid')) ?? '').replace('calendar-owner-master-', '')
    expect(masterId.length).toBeGreaterThan(8)
    await masterInputs.first().check()

    await schedule.click()
    await expect(page.getByTestId('schedule-editor')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('schedule-editor')).toHaveAttribute('data-schedule-target', masterId)
    await expect(page.getByTestId('schedule-editor-target-master')).toHaveText(masterId)
    await expect(page.getByTestId('schedule-editor')).not.toHaveAttribute('data-schedule-target', 'self')

    await page.getByRole('button', { name: 'Закрыть' }).last().click()
    await expect(page.getByTestId('schedule-editor')).toHaveCount(0)

    // Multi-select: add second master → block again
    if (masterCount >= 2) {
      await openCalendarControls(page)
      await masterInputs.nth(1).check()
      await expect(schedule).toBeDisabled()
      await expect(page.getByTestId('schedule-editor')).toHaveCount(0)
      await expect(page.getByTestId('schedule-editor-target-master')).toHaveCount(0)
    }
  })

  test('master calendar regression smoke (day/week/month)', async ({ page }, info) => {
    test.skip(!VIEWPORTS.includes(info.project.name as typeof VIEWPORTS[number]), 'target viewports')
    if (!(await apiHealthy())) test.skip(true, `API unhealthy at ${api}`)

    // employee1 is seeded as salon staff master (role=master), not an org owner.
    await loginViaStorage(page, 'employee1@demo.local', '/calendar')
    await dismissBlockingOverlays(page)
    await expect(page.getByTestId('calendar-view-tabs')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: /мой календарь/i }).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('calendar-owner-master-filter')).toHaveCount(0)
    await expect(page.getByTestId('calendar-masters-day')).toHaveCount(0)
    await expect(page.getByTestId('calendar-masters-week')).toHaveCount(0)
    const controls = await openCalendarControls(page)
    await expect(controls.getByRole('button', { name: 'Список', exact: true })).toBeVisible()

    await chooseCalendarView(page, 'День')
    await expect(
      page.getByTestId('calendar-mobile').or(page.locator('.calendar-shell.is-mobile-fc')).or(page.locator('.calendar-wrap .fc')).first(),
    ).toBeVisible({ timeout: 15_000 })
    await assertNoPageOverflow(page)

    // Master ScheduleEditor stays self-targeted
    await page.getByTestId('calendar-open-settings').click()
    await page.getByTestId('settings-open-schedule').click()
    await expect(page.getByTestId('schedule-editor')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('schedule-editor')).toHaveAttribute('data-schedule-target', 'self')
    await page.getByRole('button', { name: 'Закрыть' }).last().click()

    await chooseCalendarView(page, 'Неделя')
    await expect(page.getByTestId('calendar-masters-week')).toHaveCount(0)
    await assertNoPageOverflow(page)

    await chooseCalendarView(page, 'Месяц')
    await assertNoPageOverflow(page)

    await chooseCalendarView(page, 'Список')
    await assertNoPageOverflow(page)
  })
})
