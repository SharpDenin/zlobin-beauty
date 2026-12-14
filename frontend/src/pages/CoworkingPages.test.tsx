import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChairMarketplacePage } from './ChairMarketplacePage'
import { SalonSettingsPage } from './SalonSettingsPage'
import type { BranchCard, OrgItem } from '@/shared/lib/commerce'
import type { SalonChair } from '@/shared/lib/work-mode'

const mocks = vi.hoisted(() => ({ api: vi.fn(), cabinet: vi.fn() }))
vi.mock('@/shared/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/shared/api/client')>(),
  apiRequest: mocks.api,
}))
vi.mock('@/features/auth/AuthProvider', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'outside-master', roles: ['master'] } }),
}))
vi.mock('@/shared/lib/cabinet', () => ({ useCabinet: mocks.cabinet }))
vi.mock('@/shared/ui/Toast', () => ({ toast: { success: vi.fn() } }))
vi.mock('@/shared/ui/Hint', () => ({ Hint: () => null }))
vi.mock('@/shared/ui/MediaDropzone', () => ({ MediaDropzone: () => null }))
vi.mock('@/shared/ui/MediaImage', () => ({
  MediaImage: ({ mediaId, alt }: { mediaId: string; alt: string }) => <img alt={alt} data-media-id={mediaId} />,
}))

const makeBranch = (id: string, name: string): BranchCard => ({ id, name, city: 'Москва', address_line: 'ул. Тестовая, 1', phone: '' })
const makeSalon = (id: string, name: string, roles: string[], branches: BranchCard[]): OrgItem => ({
  organization: { id, name, type: 'salon' }, roles, branches,
})
const earlierBranch = makeBranch('earlier-branch', 'Первый филиал')
const otherBranch = makeBranch('other-branch', 'Филиал не владельца')
const selectedBranch = makeBranch('target-branch', 'Выбранный филиал')
const unrelated = makeSalon('unrelated', 'Другой салон', ['master'], [otherBranch])
const selectedOrg = makeSalon('target-salon', 'Свой салон', ['owner'], [earlierBranch, selectedBranch])
const defaultCabinet = { selectedOrg, selectedBranch, setSelectedOrgId: vi.fn() }

const makeChair = (name: string, overrides: Partial<SalonChair> = {}): SalonChair => ({
  id: name, name, organization_id: selectedOrg.organization.id, branch_id: selectedBranch.id,
  description: '', rent_note: '', status: 'active', listed_for_rent: false, space_kind: 'chair',
  photo_media_ids: ['workplace-photo'], ...overrides,
})
const profilePath = `/v1/branches/${selectedBranch.id}/coworking`
const branchPath = `/v1/branches/${selectedBranch.id}`
type RequestOptions = { method?: string; body?: Record<string, unknown> }

function renderPage(page: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{page}</QueryClientProvider>
    </MemoryRouter>,
  )
}

function mockOwnerAPI({
  initialConsent = true,
  failOnce = false,
  chairs = [] as SalonChair[],
  active = true,
} = {}) {
  let offers = initialConsent
  let shouldFail = failOnce
  mocks.api.mockImplementation(async (path: string, options?: RequestOptions) => {
    if (path === '/v1/organizations/mine') return { items: [unrelated, selectedOrg] }
    if (path === profilePath) {
      if (shouldFail) {
        shouldFail = false
        throw new Error('unavailable')
      }
      return {
        branch: { id: selectedBranch.id, facilities: { restroom: true }, photo_media_id: 'branch-photo' },
        organization_id: selectedOrg.organization.id, active, offers_coworking: offers, ready: true,
        chair_count: 2, cabinet_count: 1,
      }
    }
    if (path === branchPath && options?.method === 'PATCH') {
      offers = Boolean(options.body?.offers_coworking)
      return {}
    }
    if (path === `${branchPath}/photos`) return { items: [] }
    if (path === `/v1/chairs?organization_id=${selectedOrg.organization.id}`) return { items: chairs.map((c) => ({ ...c })) }
    if (path.startsWith('/v1/chair-leases?')) return { items: [] }
    if (path === '/v1/chairs' && options?.method === 'POST') return {}
    if (path.startsWith('/v1/chairs/') && options?.method === 'PATCH') {
      const chair = chairs.find((c) => `/v1/chairs/${c.id}` === path)
      Object.assign(chair!, options.body)
      return {}
    }
    throw new Error(`Unexpected request: ${path}`)
  })
}

beforeEach(() => {
  mocks.api.mockReset()
  mocks.cabinet.mockReset().mockReturnValue(defaultCabinet)
})
afterEach(cleanup)

describe('owner coworking settings', () => {
  it('uses the selected salon and second branch for profile and workspace changes', async () => {
    const chair = makeChair('Рабочее место')
    mockOwnerAPI({ initialConsent: false, chairs: [chair, makeChair('Не тот филиал', { branch_id: earlierBranch.id })] })
    renderPage(<SalonSettingsPage />)

    await screen.findByText('Свой салон · Выбранный филиал')
    await screen.findByText('Рабочее место')
    expect(screen.queryByText('Не тот филиал')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByLabelText('Включить коворкинг для филиала'))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }))
    await screen.findByText(/Профиль готов/)
    expect(mocks.api).toHaveBeenCalledWith(branchPath, expect.objectContaining({
      method: 'PATCH', body: expect.objectContaining({ offers_coworking: true }),
    }))
    expect(mocks.api.mock.calls.some(([path]) => path.startsWith('/v1/chairs/'))).toBe(false)
    expect(screen.getByText('Не опубликовано')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('chair-listed-toggle'))
    await screen.findByText('В витрине')
    expect(mocks.api).toHaveBeenCalledWith(`/v1/chairs/${chair.id}`, expect.objectContaining({
      method: 'PATCH', body: { listed_for_rent: true },
    }))

    fireEvent.click(screen.getByRole('radio', { name: 'Кабинет' }))
    fireEvent.click(screen.getByTestId('create-chair'))
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/v1/chairs', expect.objectContaining({
      method: 'POST',
      body: expect.objectContaining({
        organization_id: selectedOrg.organization.id, branch_id: selectedBranch.id,
        space_kind: 'cabinet', listed_for_rent: false,
      }),
    })))
  })

  it.each([
    ['an organization the user does not own', { ...defaultCabinet, selectedOrg: unrelated, selectedBranch: otherBranch }],
    ['a selected branch that belongs to a different organization', { ...defaultCabinet, selectedBranch: otherBranch }],
  ])('does not fall back when viewing %s', async (_label, cabinet) => {
    mocks.cabinet.mockReturnValue(cabinet)
    mockOwnerAPI()
    renderPage(<SalonSettingsPage />)
    await screen.findByText(/Выберите (свой салон|действующий филиал этого салона|филиал этого салона)/)
    expect(screen.queryByTestId('chair-admin')).not.toBeInTheDocument()
    expect(mocks.api.mock.calls.every(([path]) => path === '/v1/organizations/mine')).toBe(true)
  })

  it('retries profile fetches and distinguishes inactive offers from temporarily hidden ones', async () => {
    mockOwnerAPI({
      initialConsent: false, failOnce: true,
      chairs: [
        makeChair('Неактивное предложение', { status: 'inactive', listed_for_rent: true }),
        makeChair('Готовое предложение', { listed_for_rent: true }),
      ],
    })
    renderPage(<SalonSettingsPage />)
    const profile = within(await screen.findByTestId('coworking-branch'))
    expect(await profile.findByText('Не удалось проверить профиль филиала')).toBeInTheDocument()
    expect(screen.queryByText('В витрине')).not.toBeInTheDocument()

    fireEvent.click(profile.getByRole('button', { name: 'Повторить' }))
    await profile.findByText(/Коворкинг выключен/)
    expect(screen.getByText('Неактивно')).toBeInTheDocument()
    expect(screen.getByText('Скрыто из витрины')).toBeInTheDocument()
    expect(screen.queryByText('В витрине')).not.toBeInTheDocument()
  })

  it('does not present a stale listed flag from a closed branch as visible', async () => {
    mockOwnerAPI({
      active: false, chairs: [makeChair('Рабочее место закрытого филиала', { listed_for_rent: true })],
    })
    renderPage(<SalonSettingsPage />)

    await screen.findByText('Филиал закрыт. Предложения скрыты.')
    await screen.findByText('Скрыто из витрины')
    expect(screen.queryByText('В витрине')).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-chair')).not.toBeInTheDocument()
  })
})

describe('coworking marketplace', () => {
  it('shows both offer types with branch data and uses branch time for the lease', async () => {
    const branch = { id: 'foreign-branch', name: 'Филиал Центр', city: 'Москва', address_line: 'ул. Лесная, 1', timezone: 'Europe/Moscow', photo_media_id: 'branch-photo' }
    const chair = { ...makeChair('Место у окна', { id: 'chair', photo_media_ids: [] }), branch_id: branch.id, branch }
    const cabinet = { ...chair, ...makeChair('Кабинет В', { id: 'cabinet', branch_id: branch.id, space_kind: 'cabinet' }) }
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/v1/chairs/marketplace') return { items: [chair, cabinet] }
      if (path === '/v1/chairs/marketplace?space_kind=cabinet') return { items: [cabinet] }
      if (path === '/v1/me/chair-leases') return { items: [] }
      if (path === '/v1/chairs/cabinet/leases') return {}
      throw new Error(`Unexpected request: ${path}`)
    })
    renderPage(<ChairMarketplacePage />)

    expect(await screen.findAllByTestId('marketplace-chair')).toHaveLength(2)
    expect(screen.getAllByText(/Филиал Центр.*ул. Лесная/)).toHaveLength(2)
    expect(screen.getByRole('img', { name: 'Место у окна' })).toHaveAttribute('data-media-id', 'branch-photo')
    fireEvent.click(screen.getByRole('radio', { name: 'Кабинеты' }))
    const offer = await screen.findByTestId('marketplace-chair')
    expect(within(offer).getByText('Кабинет В')).toBeInTheDocument()
    expect(screen.queryByText('Место у окна')).not.toBeInTheDocument()

    fireEvent.click(within(offer).getByRole('button', { name: 'Запросить аренду' }))
    fireEvent.change(screen.getByLabelText('Начало'), { target: { value: '2027-01-15T10:00' } })
    fireEvent.change(screen.getByLabelText('Конец'), { target: { value: '2027-01-15T11:00' } })
    fireEvent.click(screen.getByTestId('submit-lease'))
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/v1/chairs/cabinet/leases', expect.objectContaining({
      method: 'POST', body: { starts_at: '2027-01-15T07:00:00.000Z', ends_at: '2027-01-15T08:00:00.000Z' },
    })))
    expect(mocks.api.mock.calls.some(([path]) => path.startsWith('/v1/branches'))).toBe(false)
  })

  it('does not report an empty marketplace on a fetch failure', async () => {
    let failed = false
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/v1/chairs/marketplace' && !failed) {
        failed = true
        throw new Error('unavailable')
      }
      return { items: [] }
    })
    renderPage(<ChairMarketplacePage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить витрину')
    expect(screen.queryByText('Нет доступных предложений')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByText('Нет доступных предложений')
  })
})
