import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useSearchParams } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { CatalogTreeAccordion } from '@/features/knowledge/CatalogTree'
import { KnowledgeListPage } from '@/pages/KnowledgeListPage'
import type { KnowledgeCategoryNode } from '@/pages/knowledge-helpers'

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>()
  return { ...actual, apiRequest: vi.fn() }
})

vi.mock('@/features/auth/AuthProvider', () => ({
  hasSupplierAccess: () => false,
  hasMasterAccess: () => true,
  hasSalonAdmin: () => false,
  useAuth: () => ({
    accessToken: 't',
    user: { id: 'u1', roles: ['master'], display_name: 'Мастер' },
  }),
}))

const mockedRequest = vi.mocked(apiRequest)

function UrlProbe() {
  const [params] = useSearchParams()
  return <div data-testid="url-q" data-query={params.toString()}>{params.get('q') ?? ''}</div>
}

function renderHub(path = '/knowledge') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/knowledge"
            element={
              <>
                <KnowledgeListPage />
                <UrlProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mockedRequest.mockImplementation(async (path: string) => {
    if (path.startsWith('/v1/knowledge/facets')) {
      return {
        categories: [{ value: 'Уход за волосами', label: 'Уход за волосами', count: 2 }],
        brands: [],
        suppliers: [],
      }
    }
    if (path.startsWith('/v1/knowledge')) {
      const q = new URL(path, 'http://x').searchParams.get('q') ?? ''
      const items = q
        ? [{ id: 'a1', title: `Hit ${q}`, category: 'Уход за волосами', brand: 'Estel', status: 'published', published: true, favorite: false, product_ids: [], category_ids: [] }]
        : [{ id: 'a0', title: 'Базовый уход', category: 'Уход за волосами', brand: 'Estel', status: 'published', published: true, favorite: false, product_ids: [], category_ids: [] }]
      return { items, total: items.length, limit: 20, offset: 0 }
    }
    if (path.includes('/v1/commerce/product-categories')) return { items: [] }
    if (path.includes('/v1/commerce/shop/products')) return { items: [] }
    throw new Error(`unexpected ${path}`)
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('KnowledgeListPage search', () => {
  it('merges a brand, tone and sort chosen before the router rerenders', async () => {
    const brand = 'EPICA Professional'
    mockedRequest.mockImplementation(async (path: string) => {
      if (path.startsWith('/v1/knowledge/facets')) {
        return { categories: [], brands: [{ value: brand, label: brand, count: 1 }], suppliers: [] }
      }
      if (path.includes('palette=1')) {
        const shade = {
          id: 's1', title: 'Крем-краска 8.1', brand, category: 'Крем краска',
          product_sheet: { shadeCode: '8.1', shadeName: 'Пепельный', series: 'COLORSHADE' },
        }
        return { items: [shade], total: 1, offset: 0 }
      }
      return { items: [], total: 0, offset: 0 }
    })
    renderHub()
    const tone = await screen.findByLabelText('Фильтр по цвету')
    const sort = screen.getByLabelText('Сортировка')
    const brands = screen.getByLabelText('Бренд')
    act(() => {
      fireEvent.change(brands, { target: { value: brand } })
      fireEvent.change(tone, { target: { value: 'Пепельный' } })
      fireEvent.change(sort, { target: { value: 'asc' } })
    })
    await waitFor(() => {
      const saved = new URLSearchParams(screen.getByTestId('url-q').dataset.query)
      expect(saved.getAll('brand')).toEqual([brand])
      expect(saved.get('tone')).toBe('Пепельный')
      expect(saved.get('tone_sort')).toBe('asc')
    })
  })

  it('keeps the palette in the URL during search, excludes it from API requests and clears it on reset', async () => {
    renderHub('/knowledge?tone=Пепельный&tone_sort=asc')
    const query = () => new URLSearchParams(screen.getByTestId('url-q').dataset.query)
    fireEvent.change(await screen.findByTestId('kb-search'), { target: { value: '8.1' } })
    await waitFor(() => expect(query().get('q')).toBe('8.1'), { timeout: 2000 })
    expect(query().get('tone')).toBe('Пепельный')
    expect(query().get('tone_sort')).toBe('asc')
    await screen.findByText('Hit 8.1')
    for (const [path] of mockedRequest.mock.calls) {
      expect(path).not.toMatch(/[?&]tone(_sort)?=/)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    await waitFor(() => expect(query().toString()).toBe(''))
  })

  it('does not inject an unrelated brand when choosing a category during search', async () => {
    renderHub()
    fireEvent.change(await screen.findByTestId('kb-search'), { target: { value: 'Otium' } })
    const catalog = await screen.findByTestId('kb-catalog-tree')
    fireEvent.click(catalog.querySelector('button')!)
    await waitFor(() => {
      expect(mockedRequest.mock.calls.some(([path]) => {
        const url = new URL(path, 'http://x')
        return url.pathname === '/v1/knowledge' && !url.searchParams.has('brand') &&
          url.searchParams.get('category') === 'Уход за волосами' && url.searchParams.get('q') === 'Otium'
      })).toBe(true)
    })
  })

  it('debounces title search into the URL and shows a result count', async () => {
    renderHub('/knowledge')
    const input = await screen.findByTestId('kb-search')
    fireEvent.change(input, { target: { value: 'Otium' } })
    expect(screen.getByTestId('url-q').textContent).toBe('')
    await waitFor(() => expect(screen.getByTestId('url-q').textContent).toBe('Otium'), { timeout: 2000 })
    expect(await screen.findByText(/Найдено:\s*1/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Очистить поиск' }))
    await waitFor(() => expect(screen.getByTestId('url-q').textContent).toBe(''))
  })
})

describe('CatalogTreeAccordion', () => {
  const nodes: KnowledgeCategoryNode[] = [
    { name: 'Уход', path: 'Уход', count: 1, children: [{ name: 'Шампуни', path: 'Уход / Шампуни', count: 1, children: [] }] },
  ]

  it('collapses the panel on mobile after a section is chosen', () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
        onchange: null,
      }),
    })
    const onSelect = vi.fn()
    const { container } = render(
      <CatalogTreeAccordion nodes={nodes} selected="" onSelect={onSelect} title="Каталог" />,
    )
    const toggle = screen.getByRole('button', { name: /Каталог/ })
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(container.querySelector('.kb-catalog')?.classList.contains('is-open')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Уход/ }))
    expect(onSelect).toHaveBeenCalledWith('Уход')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('.kb-catalog')?.classList.contains('is-open')).toBe(false)
  })
})
