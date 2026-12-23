import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClientCardPage } from '@/pages/ClientCardPage'
import { ClientsPage } from '@/pages/ClientsPage'
import type { BranchCard, OrgItem } from '@/shared/lib/commerce'

const mocks = vi.hoisted(() => ({ api: vi.fn(), auth: vi.fn(), cabinet: vi.fn(), start: vi.fn() }))
vi.mock('@/shared/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/shared/api/client')>(),
  apiRequest: mocks.api,
}))
vi.mock('@/features/auth/AuthProvider', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/auth/AuthProvider')>(),
  useAuth: mocks.auth,
}))
vi.mock('@/shared/lib/cabinet', () => ({ useCabinet: mocks.cabinet }))
vi.mock('@/features/messenger/MessengerProvider', () => ({ useMessenger: () => ({ start: mocks.start }) }))

const branch: BranchCard = {
  id: 'target-branch', organization_id: 'target-salon', name: 'Филиал на Павлова',
  city: 'Москва', address_line: 'Павлова, 46', phone: '', active: true,
}
const secondBranch = { ...branch, id: 'other-branch', name: 'Другой филиал' }
const salon: OrgItem = {
  organization: { id: 'target-salon', name: 'Салон', type: 'salon' },
  branches: [secondBranch, branch], roles: ['owner'],
}
const ownerContext = {
  kind: 'salon_owner', ready: true, selectedOrg: salon, selectedBranch: branch, master: null,
  capabilities: { isMaster: false },
}
const byBranch = `/v1/clients/directory?organization_id=target-salon&branch_id=${branch.id}`
const knownCard = {
  id: 'known-card', user_id: 'client-user', organization_id: 'target-salon',
  display_name: 'Яна Орлова', phone: '+7 (999) 123-45-67', email: null,
  segment: 'active', visit_count: 2, last_visit_at: '2026-12-01T10:00:00Z',
}
const hiddenCard = {
  ...knownCard, id: 'hidden-card', user_id: 'another-client', display_name: 'Анна Волкова',
  phone: '+79998887766', email: 'secret@example.test', contacts_hidden: true,
  segment: 'new', visit_count: 1, last_visit_at: '2026-11-18T10:00:00Z',
}

function renderClientRoute(initialPath = '/clients') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const app = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/clients" element={<ClientsPage />} />
          <Route path="/clients/:id" element={<ClientCardPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const result = render(app())
  return { rerender: () => result.rerender(app()) }
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  mocks.api.mockReset()
  mocks.start.mockReset().mockResolvedValue({})
  mocks.auth.mockReset().mockReturnValue({ accessToken: 'token', user: { id: 'owner', roles: ['client'] } })
  mocks.cabinet.mockReset().mockReturnValue(ownerContext)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('client directory', () => {
  it('lists the selected branch for an owner without a master profile and never shows the prior branch during a switch', async () => {
    mocks.api.mockImplementation((path: string) => {
      if (path === byBranch) return Promise.resolve({ items: [knownCard] })
      if (path.endsWith(`branch_id=${secondBranch.id}`)) return new Promise(() => {})
      throw new Error(`Unexpected request: ${path}`)
    })
    const app = renderClientRoute()

    expect(await screen.findByTestId('clients-count')).toHaveTextContent('Всего клиентов: 1')
    expect(mocks.api).toHaveBeenCalledWith(byBranch, expect.objectContaining({ token: 'token' }))
    expect(screen.getByRole('link', { name: /Яна Орлова.*Активные/ })).toHaveAttribute('href', '/clients/known-card')
    expect(screen.getByRole('link', { name: 'Позвонить: Яна Орлова' })).toHaveAttribute('href', 'tel:+79991234567')
    expect(screen.queryByRole('button', { name: /Написать/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('clients-invite-link')).not.toBeInTheDocument()

    mocks.cabinet.mockReturnValue({ ...ownerContext, selectedBranch: secondBranch })
    app.rerender()
    expect(screen.queryByText('Яна Орлова')).not.toBeInTheDocument()
    expect(await screen.findByText('Загрузка клиентов…')).toBeInTheDocument()
  })

  it('searches and sorts actual rows with a single filter control, while keeping hidden contact data unsearchable', async () => {
    mocks.auth.mockReturnValue({ accessToken: 'token', user: { id: 'master', roles: ['master'] } })
    mocks.cabinet.mockReturnValue({
      ...ownerContext, kind: 'private_master', selectedOrg: null, selectedBranch: null,
      master: { id: 'master-profile' }, capabilities: { isMaster: true },
    })
    mocks.api.mockResolvedValue({ items: [hiddenCard, knownCard] })
    renderClientRoute()

    expect(await screen.findByTestId('clients-count')).toHaveTextContent('Всего клиентов: 2')
    expect(mocks.api).toHaveBeenCalledWith('/v1/clients/mine', expect.anything())
    expect(screen.getByTestId('clients-invite-link')).toHaveAttribute('href', '/clients/invite')
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Яна Орлова')
    expect(screen.queryByText(hiddenCard.phone)).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Позвонить: Анна Волкова' })).not.toBeInTheDocument()

    const search = screen.getByRole('searchbox', { name: 'Поиск клиентов' })
    fireEvent.change(search, { target: { value: '8887766' } })
    expect(screen.getByTestId('clients-count')).toHaveTextContent('Найдено: 0 из 2')
    fireEvent.change(search, { target: { value: '9991234567' } })
    expect(screen.getByTestId('clients-count')).toHaveTextContent('Найдено: 1 из 2')
    fireEvent.click(screen.getByRole('button', { name: 'Очистить поиск' }))

    fireEvent.click(screen.getByRole('button', { name: 'Сортировка и фильтры' }))
    const filters = screen.getByRole('dialog', { name: 'Сортировка и фильтры' })
    fireEvent.change(within(filters).getByLabelText('Порядок'), { target: { value: 'name' } })
    fireEvent.click(within(filters).getByRole('button', { name: 'Закрыть' }))
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Анна Волкова')

    fireEvent.click(screen.getByRole('button', { name: 'Сортировка и фильтры' }))
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Сегмент'), { target: { value: 'new' } })
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(screen.getByTestId('clients-count')).toHaveTextContent('Найдено: 1 из 2')
    expect(screen.queryByText('Яна Орлова')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Написать: Анна Волкова' }))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith({ type: 'client_master', client_user_id: 'another-client' }))
  })

  it('does not fall back to another branch or an unscoped list when the selected branch becomes inactive', async () => {
    mocks.cabinet.mockReturnValue({ ...ownerContext, selectedBranch: { ...branch, active: false } })
    renderClientRoute()
    expect(await screen.findByText('Филиал недоступен')).toBeInTheDocument()
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it('opens the actual CRM card and starts a booking using the card ID, with the existing editor and history', async () => {
    mocks.api.mockImplementation((path: string) => {
      if (path === byBranch) return Promise.resolve({ items: [knownCard] })
      if (path === '/v1/clients/id/known-card') return Promise.resolve({ ...knownCard, preferences: '' })
      return Promise.resolve({ items: [] })
    })
    renderClientRoute()
    fireEvent.click(await screen.findByRole('link', { name: /Яна Орлова.*Активные/ }))

    expect(await screen.findByTestId('client-book-cta')).toHaveAttribute('href', '/calendar?client=known-card&scope=salon')
    expect(screen.getByRole('link', { name: 'Позвонить' })).toHaveAttribute('href', 'tel:+79991234567')
    expect(screen.getByRole('button', { name: 'Редактировать' })).toBeVisible()
    fireEvent.click(screen.getByTestId('client-tab-history'))
    expect(await screen.findByTestId('client-tab-history-panel')).toBeVisible()
  })

  it('keeps repeat private for a client who is also a master', async () => {
    mocks.auth.mockReturnValue({ accessToken: 'token', user: { id: knownCard.user_id, roles: ['master', 'client'] } })
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/v1/clients/id/known-card') return { ...knownCard, preferences: '' }
      if (path.endsWith('/formulas')) return { items: [
        { id: 'hidden', created_at: '2026-03-01', redacted: true, repeat_requested: true },
      ] }
      return { items: [] }
    })
    renderClientRoute('/clients/known-card')
    expect(await screen.findByRole('checkbox', { name: 'Как в прошлый раз' })).toBeChecked()
    fireEvent.click(screen.getByTestId('client-tab-analyses'))
    expect(screen.getByTestId('formula-redacted')).toBeVisible()
    expect(screen.queryByText('Новый состав')).not.toBeInTheDocument()
    expect(screen.queryByTestId('formula-stock')).not.toBeInTheDocument()
    expect(mocks.api.mock.calls.some(([path]) => path.includes('/inventory'))).toBe(false)
  })

  it('never substitutes the first active salon for the card’s former salon', async () => {
    mocks.auth.mockReturnValue({ accessToken: 'token', user: { id: 'master', roles: ['master'] } })
    mocks.cabinet.mockReturnValue({
      ...ownerContext, kind: 'private_master', selectedOrg: null, selectedBranch: null,
      master: { id: 'master-profile' }, capabilities: { isMaster: true },
    })
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/v1/clients/id/known-card') return { ...knownCard, organization_id: 'former', preferences: '' }
      if (path === '/v1/organizations/mine') return { items: [salon] }
      if (path.endsWith('/formulas')) return { items: [
        { id: 'visible', created_at: '2026-03-01', repeat_requested: true, components: ['8.1 15 г'] },
      ] }
      return { items: [] }
    })
    renderClientRoute('/clients/known-card')
    expect(await screen.findByText('Склад недоступен')).toBeVisible()
    expect(screen.getByTestId('client-book-cta')).toHaveAttribute('href', '/calendar?client=known-card')
    expect(mocks.api.mock.calls.some(([path]) => path.includes('/inventory'))).toBe(false)
  })
})
