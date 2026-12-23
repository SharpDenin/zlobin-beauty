import { expect, test } from '@playwright/test'

test.skip(process.env.SALON_X_QA !== '1', 'Requires isolated QA with the EPICA knowledge and product catalogues')

test('EPICA · 217 оттенков, фильтры, фото и точный переход в магазин', async ({ page, baseURL }, info) => {
  expect(baseURL).toBe('http://127.0.0.1:15173')
  const colorScheme = ['phone-430', 'tablet-768'].includes(info.project.name) ? 'dark' : 'light'
  await page.emulateMedia({ colorScheme })
  const prompt = page.getByTestId('email-verify-prompt-dismiss')
  await page.addLocatorHandler(prompt, () => prompt.click())
  const brand = 'EPICA Professional'
  const sku = '91022'
  const login = await page.request.post('/v1/auth/login', {
    data: { email: 'master2@demo.local', password: process.env.SEED_PASSWORD ?? 'Password123!' },
  })
  expect(login.status()).toBe(200)
  const { access_token: accessToken, refresh_token: refreshToken, user } = await login.json()
  await page.addInitScript(auth => {
    if (location.origin === 'http://127.0.0.1:15173') localStorage.setItem('zb.auth', JSON.stringify(auth))
  }, { accessToken, refreshToken, user })
  const res = await page.request.get('/v1/commerce/shop/products', {
    params: { brand, q: sku, limit: 50 }, headers: { Authorization: 'Bearer ' + accessToken },
  })
  expect(res.status()).toBe(200)
  const products = (await res.json()).items.filter((it: { sku: string; brand: string }) => it.sku === sku && it.brand === brand)
  expect(products).toHaveLength(1)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  const snapshot = async (name: string) => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
  }
  await page.goto('/knowledge')
  await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
  await page.getByLabel('Бренд', { exact: true }).selectOption(brand)
  const palette = page.getByRole('region', { name: 'Палитра красителей' })
  await expect(palette.locator('.kb-shade')).toHaveCount(217, { timeout: 25000 })
  await palette.getByLabel('Фильтр по цвету').selectOption({ label: 'Пепельный' })
  await palette.getByLabel('Сортировка').selectOption('asc')
  await expect(page).toHaveURL(url => url.searchParams.get('brand') === brand
    && url.searchParams.get('tone') === 'Пепельный' && url.searchParams.get('tone_sort') === 'asc')
  await expect(palette.getByLabel('Фильтр по цвету')).toHaveValue('Пепельный')
  await expect(palette.getByLabel('Сортировка')).toHaveValue('asc')
  const shade = palette.locator('.kb-shade').filter({ hasText: /^8\.1$/ }).and(page.getByRole('link', { name: /COLORSHADE 8\.1 /i }))
  await expect(shade).toHaveCount(1)
  await shade.scrollIntoViewIfNeeded()
  await expect.poll(() => shade.locator('img').evaluateAll(imgs => (imgs[0] as HTMLImageElement)?.naturalWidth ?? 0)).toBeGreaterThan(0)
  await snapshot('palette')
  await page.getByTestId('kb-search').fill('8.1')
  await expect(page).toHaveURL(/q=8.1/)
  await expect(shade).toBeVisible()
  await shade.click()
  await expect(page.getByRole('heading', { name: '8.1', exact: true })).toBeVisible()
  const buy = page.getByRole('link', { name: /^В магазин ·/ })
  await expect(buy).toHaveAttribute('href', '/shop/' + products[0].id, { timeout: 15000 })
  await expect.poll(() => page.locator('.kb-shade-head img').evaluateAll(imgs => (imgs[0] as HTMLImageElement)?.naturalWidth ?? 0)).toBeGreaterThan(0)
  await snapshot('article')
  await buy.click()
  await expect(page.getByRole('heading', { name: products[0].name, level: 1 })).toBeVisible()
  await snapshot('product')
  await page.goBack()
  await page.getByRole('link', { name: /К базе знаний/ }).click()
  await expect(page.getByTestId('kb-search')).toHaveValue('8.1')
  await expect(page.getByLabel('Бренд', { exact: true })).toHaveValue(brand)
  await expect(palette.getByLabel('Фильтр по цвету')).toHaveValue('Пепельный')
  await expect(palette.getByLabel('Сортировка')).toHaveValue('asc')
  await page.getByRole('button', { name: 'Сбросить всё' }).click()
  await expect(page).toHaveURL(baseURL + '/knowledge')
  await expect(palette.locator('.kb-shade')).toHaveCount(217)
  expect(errors).toEqual([])
})
