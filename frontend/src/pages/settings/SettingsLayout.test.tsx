import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SettingsLayout } from './SettingsLayout'

afterEach(cleanup)

describe('SettingsLayout', () => {
  it('redirects /settings to appearance and keeps section nav', () => {
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <Routes>
          <Route path="/settings" element={<SettingsLayout />}>
            <Route path="appearance" element={<div data-testid="appearance-outlet">Оформление</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('settings-page')).toBeInTheDocument()
    expect(screen.getByTestId('appearance-outlet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Оформление' })).toHaveAttribute('href', '/settings/appearance')
    expect(screen.getByRole('link', { name: 'Уведомления' })).toHaveAttribute('href', '/settings/notifications')
    expect(screen.getByRole('link', { name: 'Профиль' })).toHaveAttribute('href', '/profile')
    const nav = screen.getByRole('navigation', { name: 'Разделы настроек' })
    expect(within(nav).getAllByRole('link')).toHaveLength(3)
    expect(within(nav).getByRole('link', { name: 'Оформление' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Аккаунт' })).toHaveAttribute('href', '/settings/account')
  })

  it('keeps the salon deep link available outside the personal tabs', () => {
    render(
      <MemoryRouter initialEntries={['/settings/salons']}>
        <Routes>
          <Route path="/settings" element={<SettingsLayout />}>
            <Route path="salons" element={<h2>Мои салоны</h2>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: 'Мои салоны' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Мои салоны' })).not.toBeInTheDocument()
  })
})
