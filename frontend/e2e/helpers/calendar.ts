import { expect, type Page } from '@playwright/test'

export async function openCalendarControls(page: Page) {
  const controls = page.getByRole('dialog', { name: 'Вид, фильтры и настройки' })
  if (!(await controls.isVisible())) await page.getByTestId('calendar-open-settings').click()
  await expect(controls).toBeVisible()
  return controls
}

export async function chooseCalendarView(page: Page, view: 'День' | 'Неделя' | 'Месяц' | 'Список') {
  const controls = await openCalendarControls(page)
  await controls.getByTestId('calendar-view-tabs').getByRole('button', { name: view, exact: true }).click()
  await controls.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(controls).toBeHidden()
}
