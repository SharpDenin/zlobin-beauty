import { expect, test } from '@playwright/test'

test.skip(process.env.SALON_X_QA !== '1', 'Изолированный стенд с сотрудниками демосалона')

const scenarios = [
  ['admin1', 'Администратор салона', '/calendar?scope=salon', 'Календарь салона'],
  ['employee1', 'Мастер салона', '/calendar', 'Мой календарь'],
  ['master2', 'Частный мастер', '/calendar', 'Мой календарь'],
  ['master1', 'Владелец', '/calendar', 'Мой календарь'],
] as const

for (const [login, role, url, title] of scenarios) {
  test(role + ' · календарь и рабочая область', async ({ page, baseURL }, info) => {
    expect(baseURL).toBe('http://127.0.0.1:15173')
    const prompt = page.getByTestId('email-verify-prompt-dismiss')
    await page.addLocatorHandler(prompt, () => prompt.click())
    const session = await page.request.post('/v1/auth/login', {
      data: { email: login + '@demo.local', password: process.env.SEED_PASSWORD ?? 'Password123!' },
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
