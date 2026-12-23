import { test, expect, type Page } from './helpers/mobile-app'

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'block' })

async function open(page: Page, path: string, client = false, wish = false) {
  const person = {
    id: client ? 'client' : 'owner', display_name: client ? 'Анна' : 'Елена',
    roles: client ? ['client'] : ['master', 'salon_owner'], email: 'preview@example.test',
    city: 'Красноярск', email_verified: true, status: 'active',
  }
  const token = `preview.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture`
  await page.addInitScript(({ token, person }) => {
    localStorage.setItem('zb.auth', JSON.stringify({ accessToken: token, refreshToken: token, user: person }))
  }, { token, person })
  const requests: string[] = []
  const formula = { id: 'formula', created_at: '2026-04-04T10:00:00Z', repeat_requested: wish,
    brand: 'EPICA', components: [{ label: '8.1 40 г' }] }
  await page.route('**/v1/**', async route => {
    const req = route.request()
    const endpoint = new URL(req.url()).pathname
    requests.push(req.method() + ' ' + endpoint)
    let json: unknown = { items: [] }
    if (endpoint === '/v1/auth/me') json = person
    if (endpoint === '/v1/organizations/mine' && !client) json = { items: [{
      organization: { id: 'org', type: 'salon', name: 'Студия', city: person.city, status: 'active' },
      roles: ['owner', 'master'], branches: [{ id: 'branch', name: 'Центр', city: person.city, timezone: 'Asia/Krasnoyarsk', active: true }],
    }] }
    if (endpoint === '/v1/me/master') json = client ? { master: null } : {
      master: { id: 'master', user_id: person.id, display_name: person.display_name, city: person.city, work_type: 'private_practice', specializations: [] },
      services: [],
    }
    if (endpoint === '/v1/notifications') json = { items: [
      { id: 'old', title: 'Отчёт за неделю', body: 'ДлинноеСлово'.repeat(12), created_at: '2026-04-01T10:00:00Z', read_at: '2026-04-02T10:00:00Z' },
    ] }
    if (endpoint === '/v1/clients/id/card') json = {
      id: 'card', user_id: 'client', organization_id: 'org', display_name: 'Анна', preferences: '',
    }
    if (endpoint === '/v1/clients/id/card/formulas') json = { items: [formula] }
    if (endpoint === '/v1/clients/id/card/formulas/formula/repeat' && req.method() === 'PUT') {
      formula.repeat_requested = req.postDataJSON().repeat_requested
      json = { repeat_requested: formula.repeat_requested }
    }
    if (endpoint === '/v1/me/inventory') json = { location: { id: 'stock' }, items: [{
      product_id: 'dye', product_name: 'ColorShade 8.1', brand: 'EPICA', available: 12, qty_incoming: 8, unit: 'g',
    }] }
    await route.fulfill({ json })
  })
  await page.goto(path)
  return requests
}

async function checkDialog(page: Page) {
  const sheet = page.getByRole('dialog').locator('.modal-sheet')
  await expect(sheet).toBeVisible()
  expect(await sheet.evaluate(panel => {
    const rect = panel.getBoundingClientRect()
    return panel.scrollWidth <= panel.clientWidth + 1 &&
      [...panel.querySelectorAll('input, select, button, a')].every(el => {
        const box = el.getBoundingClientRect()
        return box.left >= rect.left - 1 && box.right <= rect.right + 1
      })
  })).toBe(true)
}

test('управление плитками, сохранение, история прочитанных и переход с логотипа', async ({ page }, info) => {
  const requests = await open(page, '/settings/account')
  await expect(page.getByTestId('settings-account-session')).toBeVisible()
  expect(requests.some(r => r.includes('user-counters'))).toBe(false)
  await page.getByRole('link', { name: 'На главную' }).first().tap()
  await page.getByRole('button', { name: 'Настроить плитки' }).tap()
  await checkDialog(page)
  await page.getByLabel('Плитка 1', { exact: true }).selectOption('/services')
  await page.getByLabel('Ниже: Финансы').tap()
  await page.screenshot({ path: info.outputPath('tiles.png') })
  await page.getByRole('button', { name: 'Сохранить', exact: true }).tap()
  const tiles = page.locator('.owner-start-tile')
  await expect(tiles).toHaveText([/Услуги/, /Склад/, /Финансы/, /Настройки салона/])
  await page.reload()
  await expect(tiles.first()).toContainText('Услуги')
  await page.getByRole('button', { name: 'История уведомлений' }).tap()
  await expect(page.getByText('Отчёт за неделю')).toBeVisible()
  await checkDialog(page)
  await page.getByRole('button', { name: 'Закрыть' }).tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('пожелание клиента сохраняется и снимается без обращения к складу', async ({ page }) => {
  const requests = await open(page, '/clients/card', true)
  const checkbox = page.getByRole('checkbox', { name: 'Как в прошлый раз' })
  await checkbox.tap()
  await expect(page.getByTestId('formula-preference')).toContainText('Мастер увидит пожелание')
  await expect(checkbox).toBeChecked()
  await page.reload()
  await expect(checkbox).toBeChecked()
  await checkbox.tap()
  await expect(page.getByTestId('formula-preference')).toContainText('Попросить мастера повторить')
  await expect(checkbox).not.toBeChecked()
  expect(requests.filter(r => r.includes('/formula/repeat'))).toHaveLength(2)
  expect(requests.some(r => r.includes('/inventory'))).toBe(false)
})

test('мастер получает черновик с недостачей без автоматической отправки', async ({ page }) => {
  const requests = await open(page, '/clients/card', false, true)
  const stock = page.getByTestId('formula-stock')
  await expect(stock).toContainText('Заказать 20 г')
  await stock.getByRole('button', { name: 'Заказать недостающее' }).tap()
  await expect(page).toHaveURL(/inventory\?order=direct/)
  expect(await page.evaluate(() => history.state.usr.directOrder)).toMatchObject({
    orgId: 'org', items: [{ productId: 'dye', qty: 20, unit: 'g' }],
  })
  expect(requests.some(r => r === 'POST /v1/commerce/supplier-orders')).toBe(false)
})
