import { test, expect, type APIRequestContext } from '@playwright/test'

async function expectPng(request: APIRequestContext, url: URL, size: number) {
  const res = await request.get(url.toString())
  expect(res.ok(), `icon ${url.pathname}`).toBeTruthy()
  expect(res.headers()['content-type'] ?? '').toMatch(/image\/png/i)
  const png = await res.body()
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
}

test.describe('PWA', () => {
  test('manifest, app shell and service worker registration', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone-390', 'once')

    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await page.addInitScript(() => {
      sessionStorage.setItem('test:page-starts', String(Number(sessionStorage.getItem('test:page-starts')) + 1))
    })

    await page.goto('/login')
    await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('button', { name: 'Войти' })).toBeVisible()
    expect(pageErrors, pageErrors.join('\n')).toEqual([])

    const manifestHref = await page.locator('link[rel="manifest"]').first().getAttribute('href', { timeout: 15_000 })
    expect(manifestHref).toBeTruthy()
    const manifestUrl = new URL(manifestHref!, page.url()).toString()
    const manifestRes = await page.request.get(manifestUrl)
    expect(manifestRes.ok(), `manifest ${manifestUrl} → ${manifestRes.status()}`).toBeTruthy()
    const contentType = manifestRes.headers()['content-type'] ?? ''
    expect(contentType).toMatch(/json|webmanifest/i)
    const manifest = await manifestRes.json() as {
      name?: string
      short_name?: string
      display?: string
      start_url?: string
      scope?: string
      background_color?: string
      theme_color?: string
      icons?: Array<{ src: string; sizes: string; purpose?: string }>
    }
    expect(manifest.name).toBe('Salon-X')
    expect(manifest.short_name).toBe('Salon-X')
    expect(manifest.display).toBe('standalone')
    expect(manifest.start_url).toMatch(/^\//)
    expect(manifest.scope).toMatch(/^\//)
    expect(manifest.background_color).toBe('#0B0D12')
    expect(manifest.theme_color).toBe('#0B0D12')
    const sizes = new Set((manifest.icons ?? []).map((i) => i.sizes))
    expect(sizes.has('192x192')).toBeTruthy()
    expect(sizes.has('512x512')).toBeTruthy()
    expect((manifest.icons ?? []).some((i) => (i.purpose ?? '').includes('maskable'))).toBeTruthy()

    for (const icon of manifest.icons ?? []) {
      expect(icon.src).toMatch(/^\/icons\/salonix-/)
      await expectPng(page.request, new URL(icon.src, manifestUrl), Number(icon.sizes.split('x')[0]))
    }
    for (const [rel, file, size] of [
      ['icon', 'salonix-favicon.png', 48],
      ['apple-touch-icon', 'salonix-apple-touch.png', 180],
    ] as const) {
      const link = page.locator(`link[rel="${rel}"]`)
      await expect(link).toHaveAttribute('href', `/icons/${file}`)
      await expectPng(page.request, new URL(`/icons/${file}`, page.url()), size)
    }
    await expect(page.locator('img[src="/logo.png"]')).toBeVisible()

    // The production preview serves a worker; Vite dev may intentionally omit it.
    const workerUrl = new URL('/sw.js', page.url()).toString()
    const workerRes = await page.request.get(workerUrl)
    if (process.env.SALON_X_QA === '1') {
      expect(workerRes.ok()).toBe(true)
      expect(workerRes.headers()['content-type']).toMatch(/javascript/)
    }
    if (workerRes.ok() && /javascript/.test(workerRes.headers()['content-type'] ?? '')) {
      await expect.poll(() => page.evaluate(async () => {
        const worker = (await navigator.serviceWorker.getRegistration())?.active
        return worker?.state === 'activated' ? worker.scriptURL : null
      }).catch(() => null), { timeout: 20_000 }).toBe(workerUrl)
      await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(workerUrl)
      await page.getByLabel('Email').fill('qa-offline@example.test')
      await page.context().setOffline(true)
      try {
        await expect(page.getByText('Нет подключения', { exact: true })).toBeVisible()
        await expect(page.getByLabel('Email')).toHaveValue('qa-offline@example.test')
        expect(await page.evaluate(() => sessionStorage.getItem('test:page-starts'))).toBe('1')
        const shell = await page.reload()
        expect(shell?.fromServiceWorker()).toBe(true)
        await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible()
        if (process.env.SALON_X_QA === '1') {
          expect(shell?.headers()['content-security-policy']).toContain("default-src 'self'")
          const cachedPaths = await page.evaluate(async () => {
            const cachesInUse = await Promise.all((await caches.keys()).map(key => caches.open(key)))
            const requests = (await Promise.all(cachesInUse.map(cache => cache.keys()))).flat()
            return requests.map(req => new URL(req.url).pathname)
          })
          expect(cachedPaths.filter(path => /^\/(?:api|v1)\//.test(path))).toEqual([])
          for (const route of ['KnowledgeEditorPage', 'SalonReportsPage', 'SupplierAnalyticsPage', 'SupplierRepDetailPage']) {
            expect(cachedPaths.some(path => path.startsWith('/assets/' + route + '-') && path.endsWith('.js')), route).toBe(true)
          }
        }
      } finally {
        await page.context().setOffline(false)
      }
      await expect(page.getByText('Нет подключения', { exact: true })).toBeHidden()
      expect(pageErrors).toEqual([])
    }

    await expect(page.getByText(/Failed to fetch|NetworkError|ChunkLoadError/i)).toHaveCount(0)
  })
})
