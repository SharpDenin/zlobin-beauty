import { resolve } from 'node:path'
import { expect, test } from './helpers/mobile-app'

test.use({ hasTouch: true, isMobile: true })

test('palette filters, manufacturer photo, exact market product and return to results', async ({ page }, info) => {
  const user = { id: 'm', roles: ['master'], display_name: 'Мастер', email: 'master@example.test', status: 'active', city: 'Красноярск' }
  const token = 'preview.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.fixture'
  await page.addInitScript(({ user, token, light }) => {
    localStorage.setItem('zb.auth', JSON.stringify({ user, accessToken: token, refreshToken: token }))
    localStorage.setItem('zb.theme', light ? 'light' : 'dark')
  }, { user, token, light: info.project.name.includes('390') })

  const brand = 'EPICA Professional'
  const product = {
    id: '89135eaf-b3ac-4127-aac7-d2af078b0f3f', brand, sku: '91022',
    name: 'COLORSHADE 8.1 Крем-краска светло-русый пепельный, 100 мл.',
    price_minor: 56000, volume_label: '100 мл', currency: 'RUB', unit: 'pcs', available: 2,
    organization_id: 'supplier', audience: 'professional_only', published: true, for_sale: true,
  }
  const sheet = { shadeCode: '8.1', shadeName: 'Пепельный', series: 'COLORSHADE', sku: product.sku }
  const category = 'Окрашивание и осветление / Окрашивание / Крем краска'
  const article = {
    id: 'a', title: product.name, category, brand, author_name: 'EPICA', cover_media_id: '504',
    content_format: 'doc_json', product_ids: [], created_at: '2026-01-01T10:00:00Z',
    content: JSON.stringify({ type: 'doc', content: [{ type: 'productSheet', attrs: sheet }] }),
  }
  const consulted: URL[] = []
  await page.route(/\/v1\//, async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    consulted.push(url)
    let json: unknown = { items: [] }
    if (path === '/v1/auth/me') json = user
    else if (path === '/v1/me/master') json = { master: { user_id: user.id }, services: [] }
    else if (path === '/v1/knowledge/facets') json = {
      categories: [{ value: category, label: category, count: 2 }],
      brands: [{ value: brand, label: brand, count: 2 }], suppliers: [],
    }
    else if (path === '/v1/knowledge') {
      const items = [{ ...article, product_sheet: sheet },
        { ...article, id: 'b', title: 'COLORSHADE 5.0', cover_media_id: '425', product_sheet: { ...sheet, shadeName: 'Натурально холодный', shadeCode: '5.0' } },
      ].filter((item) => item.title.includes(url.searchParams.get('q') ?? ''))
      json = { items, total: items.length, offset: 0 }
    } else if (path === '/v1/knowledge/a') json = article
    else if (path === '/v1/commerce/shop/products') json = { items: [{ ...product, id: 'wrong', sku: '910220' }, product] }
    else if (path === '/v1/commerce/shop/products/' + product.id) json = product
    else if (path === '/v1/suppliers/supplier') json = { id: 'supplier', name: 'Поставщик' }
    else if (path === '/v1/commerce/shop/cart') json = { items: [], total_minor: 0 }
    else if (/^\/v1\/media\/(504|425)\/content$/.test(path)) {
      return route.fulfill({ path: resolve('../seed/media/epica', path.split('/')[3] + '.jpg') })
    }
    await route.fulfill({ json })
  })

  async function noOverflow() {
    expect(await page.locator('main').evaluate((main) => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  }

  await page.goto('/knowledge')
  await expect(page.getByLabel('Фильтр по цвету')).toBeVisible()
  await page.getByLabel('Фильтр по цвету').selectOption({ label: 'Пепельный' })
  await expect(page.locator('.kb-shade')).toHaveCount(1)
  await expect(page.locator('.kb-shade img')).toBeVisible()
  await noOverflow()
  await page.getByLabel('Бренд', { exact: true }).selectOption(brand)
  await page.getByTestId('kb-search').fill('8.1')
  await expect(page).toHaveURL(/q=8.1/)
  await expect(page.locator('.kb-shade')).toHaveText('8.1')
  expect(consulted.some((u) => u.searchParams.get('q') === '8.1' && u.searchParams.get('brand') === brand && u.searchParams.has('palette'))).toBe(true)
  await page.locator('.kb-shade').tap()
  await expect(page.getByRole('heading', { name: '8.1' })).toBeVisible()
  const buy = page.getByRole('link', { name: /^В магазин ·/ })
  await expect(buy).toHaveAttribute('href', '/shop/' + product.id)
  await page.getByText('Полная инструкция').tap()
  await expect(page.getByText('91022')).toBeVisible()
  await noOverflow()
  await buy.tap()
  await expect(page).toHaveURL(/\/shop\/89135eaf-/)
  await expect(page.getByRole('heading', { name: product.name, level: 1 })).toBeVisible()
  await noOverflow()
  await page.goBack()
  await page.getByRole('link', { name: /К базе знаний/ }).tap()
  await expect(page.getByTestId('kb-search')).toHaveValue('8.1')
  await expect(page.getByLabel('Бренд', { exact: true })).toHaveValue(brand)
})
