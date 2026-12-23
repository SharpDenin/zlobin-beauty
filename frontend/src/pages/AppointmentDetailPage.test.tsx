import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { AppointmentDetailPage } from './AppointmentDetailPage'

const api = vi.hoisted(() => vi.fn())
vi.mock('@/shared/api/client', async (original) => ({ ...await original<typeof import('@/shared/api/client')>(), apiRequest: api }))
vi.mock('@/features/auth/AuthProvider', async (original) => ({
  ...await original<typeof import('@/features/auth/AuthProvider')>(),
  useAuth: () => ({ accessToken: 'token', user: { id: 'm', roles: ['master'] } }),
}))
vi.mock('@/shared/lib/cabinet', () => ({ useCabinet: () => ({ kind: 'private_master' }) }))
vi.mock('@/features/messenger/MessengerProvider', () => ({ useMessenger: () => ({}) }))
vi.mock('@/shared/ui/Toast', () => ({ useToast: () => ({}) }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('preserves both doses, selected units and privacy when completing a colouring visit', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  api.mockImplementation(async (path: string) => {
    if (path === '/v1/me/subscription') return { effective_plan: 'premium' }
    if (path.endsWith('/scheme-template')) return { exists: true, fields: [
      { key: 'technique', label: 'Техника' }, { key: 'dye', label: 'Краситель' },
      { key: 'oxidizer', label: 'Оксид' }, { key: 'proportions', label: 'Пропорции' },
    ] }
    if (path === '/v1/appointments/a') return {
      id: 'a', master_user_id: 'm', client_user_id: 'u', service_name: 'Окрашивание', status: 'in_progress',
      price_minor: 300000, starts_at: '2026-03-01T10:00:00Z', ends_at: '2026-03-01T11:00:00Z',
    }
    if (path.endsWith('/complete')) return {}
    throw new Error('Unexpected request ' + path)
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/appointments/a']}>
        <Routes><Route path="/appointments/:id" element={<AppointmentDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
  change(await screen.findByLabelText('Краситель'), 'EPICA')
  change(screen.getByLabelText('Техника'), 'Тонирование')
  change(screen.getByLabelText('Пропорции'), '1:1')
  change(screen.getByLabelText('Оксид'), '6%')
  const first = within(screen.getByRole('group', { name: 'Дозировка 1' }))
  change(first.getByLabelText('Продукт / материал'), '8.1')
  change(first.getByLabelText('Бренд'), 'EPICA')
  change(first.getByLabelText('Количество'), '15,5')
  fireEvent.click(screen.getByText('Добавить дозировку'))
  const second = within(screen.getByRole('group', { name: 'Дозировка 2' }))
  change(second.getByLabelText('Количество'), '10')
  expect(screen.getByTestId('complete-appointment')).toBeDisabled()
  change(second.getByLabelText('Продукт / материал'), '8.1')
  change(second.getByLabelText('Бренд'), 'EPICA')
  change(second.getByLabelText('Единица'), 'мл')
  fireEvent.click(screen.getByText('Добавить дозировку'))
  fireEvent.click(within(screen.getByRole('group', { name: 'Дозировка 3' })).getByText('Убрать'))
  fireEvent.click(screen.getByTestId('omit-formula'))
  fireEvent.click(screen.getByTestId('complete-appointment'))
  await waitFor(() => expect(api).toHaveBeenCalledWith('/v1/appointments/a/complete', expect.objectContaining({
    method: 'POST', body: expect.objectContaining({ omit_formula: true, components: [
      { name: '8.1', brand: 'EPICA', qty: '15,5', unit: 'г', proportion: '' },
      { name: '8.1', brand: 'EPICA', qty: '10', unit: 'мл', proportion: '' },
    ] }),
  })))
})
