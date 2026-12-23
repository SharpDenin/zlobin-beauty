import { test as base } from '@playwright/test'
import { isAbsolute, relative, resolve } from 'node:path'
import { stat } from 'node:fs/promises'

export { expect, type Page, type Route, type Locator, devices } from '@playwright/test'

// The same browser scenarios work with the dev server or an isolated production
// build on machines where loopback is unavailable. Specs own their API fixtures.
export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const dir = process.env.ZB_STATIC_APP
    if (dir && baseURL) {
      const root = resolve(dir)
      const origin = new URL(baseURL).origin
      await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin !== origin || url.pathname.startsWith('/v1/')) return route.abort()
        const path = resolve(root, '.' + decodeURIComponent(url.pathname))
        const rel = relative(root, path)
        if (isAbsolute(rel) || rel.startsWith('..') || rel.includes(':')) return route.abort()
        const file = (await stat(path).catch(() => null))?.isFile()
        if (!file && !route.request().isNavigationRequest()) return route.fulfill({ status: 404 })
        await route.fulfill({ path: file ? path : resolve(root, 'index.html') })
      })
    }
    await use(page)
  },
})
