import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

test.skip(process.env.SALON_X_QA !== '1', 'Изолированный стенд с сотрудниками демосалона')

const scenarios = [
  ['admin1', 'Администратор салона', '/calendar?scope=salon', 'Календарь салона'],
  ['employee1', 'Мастер салона', '/calendar', 'Мой календарь'],
  ['master2', 'Личный склад мастера', '/calendar', 'Мой календарь'],
  ['private', 'Частный мастер без салона', '/calendar', 'Мой календарь'],
  ['master1', 'Владелец', '/calendar', 'Мой календарь'],
] as const

for (const [login, role, url, title] of scenarios) {
  test(role + ' · календарь и рабочая область', async ({ page, baseURL }, info) => {
    expect(baseURL).toBe('http://127.0.0.1:15173')
    const prompt = page.getByTestId('email-verify-prompt-dismiss')
    await page.addLocatorHandler(prompt, () => prompt.click())
    const credentials = {
      email: (login === 'private' ? 'private-' + randomUUID() : login) + '@demo.local',
      password: process.env.SEED_PASSWORD ?? 'Password123!',
    }
    if (login === 'private') {
      const registration = await page.request.post('/v1/auth/register', {
        data: { ...credentials, display_name: 'Частный мастер QA', as_master: true },
        maxRedirects: 0,
      })
      expect(registration.ok()).toBe(true)
    }
    const session = await page.request.post('/v1/auth/login', {
      data: credentials, maxRedirects: 0,
    })
    expect(session.status()).toBe(200)
    const { user, access_token: accessToken, refresh_token: refreshToken } = await session.json()
    await page.addInitScript(auth => {
      if (location.origin === 'http://127.0.0.1:15173' && !localStorage.getItem('zb.auth')) {
        localStorage.setItem('zb.auth', JSON.stringify(auth))
      }
    }, { user, accessToken, refreshToken })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    const check = async (label: string, name: string) => {
      await expect(page.getByRole('heading', { name: label, exact: true }).first()).toBeVisible({ timeout: 15_000 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
    }
    await page.goto(url)
    await check(title, 'calendar')
    if (login === 'private') {
      const openMenu = page.getByRole('button', { name: 'Открыть боковое меню' })
      if (await openMenu.isVisible()) await openMenu.click()
      await expect(page.getByRole('link', { name: 'Профиль', exact: true }).locator('small')).toHaveText('Свободный мастер')
      const personal = page.waitForResponse(r => new URL(r.url()).pathname === '/v1/me/inventory')
      await page.goto('/inventory')
      const stock = await personal
      expect(stock.status()).toBe(200)
      expect(await stock.json()).toMatchObject({
        location: { kind: 'master', owner_user_id: user.id, organization_id: user.id },
      })
      await check('Мой склад', 'inventory-empty')
      await expect(page.getByRole('heading', { name: 'На складе пока ничего нет' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Оформить заказ' })).toHaveAttribute('href', '/inventory?order=direct&organization_id=' + user.id)
      await page.goto('/inventory?organization_id=' + randomUUID())
      await expect(page.getByRole('alert')).toContainText('Склад этой организации недоступен')
      await expect(page.getByRole('link', { name: 'Оформить заказ' })).toHaveCount(0)
    }
    if (login === 'master1') {
      await page.goto('/calendar?scope=salon')
      await check('Календарь салона', 'salon')
      await page.goto('/warehouse')
      await check('Склад', 'warehouse')
      const delivery = page.getByRole('link', { name: 'На приёмке', exact: true })
      await expect(delivery).toHaveAttribute('href', /^\/warehouse\/receipts\?.*location_id=/)
      await delivery.click()
      await check('Поставки / На приёмке', 'receipts')
      await expect(page.getByText('Принятые товары поступят на выбранный склад.')).toBeVisible()
    }
    if (login === 'master2') {
      await page.goto('/inventory')
      await check('Мой склад', 'inventory')
      await page.getByRole('link', { name: 'На приёмке', exact: true }).click()
      await check('Поставки / На приёмке', 'receipts')
      await expect(page.getByText(/Принятые товары поступят на личный склад/)).toBeVisible()
    }
    expect(errors).toEqual([])
  })
}
