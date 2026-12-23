import { defineConfig, devices } from '@playwright/test'
import base from './playwright.config'

export default defineConfig({
  ...base,
  testMatch: [
    '**/mobile-redesign.spec.ts', '**/calendar-workspace.spec.ts', '**/calendar-booking-flow.spec.ts',
    '**/mobile-home-repeat.spec.ts', '**/knowledge-palette.spec.ts', '**/direct-order-rep.spec.ts',
  ],
  expect: { timeout: 15_000 },
  reporter: 'list',
  outputDir: 'test-results/mobile-redesign',
  projects: [
    { name: 'android', device: devices['Pixel 7'] },
    { name: 'samsung', device: devices['Galaxy S24'] },
    { name: 'iphone', device: devices['iPhone 13'] },
  ].flatMap(({ name, device }) => [360, 390, 430].map((width) => ({
    name: `${name}-${width}`,
    use: {
      ...device,
      viewport: { width, height: width === 360 ? 800 : width === 390 ? 844 : 932 },
      deviceScaleFactor: 1, reducedMotion: 'reduce',
    },
  }))),
})
