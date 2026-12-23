import { defineConfig } from '@playwright/test'
import mobile from './playwright.mobile.config'

// Run the production bundle through nginx, using the same touch devices as the isolated UI suite.
export default defineConfig({
  ...mobile,
  webServer: undefined,
  use: { ...mobile.use, baseURL: 'http://127.0.0.1:15173' },
  testMatch: '**/live-*.spec.ts',
  outputDir: '../test-results/live-mobile',
})
