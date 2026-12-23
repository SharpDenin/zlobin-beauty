import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BranchCard, OrgItem, SupplierOrder } from '@/shared/lib/commerce'
import { RepPage } from './RepPage'
import { SupplierHomePage } from './SupplierHomePage'
import { SupplierClientOrdersPage } from './SupplierClientOrdersPage'
import { fulfillmentLines } from './shop-helpers'
import { SupplierOrdersPage } from './SupplierOrdersPage'
import { SupplierProductsPage } from './SupplierProductsPage'

const mocks = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock('@/shared/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/shared/api/client')>(),
  apiRequest: mocks.api,
}))
vi.mock('@/features/auth/AuthProvider', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user' } }),
}))

const salon: BranchCard = { id: 'salon', name: 'Студия Линия', city: 'Москва', address_line: 'Лесная, 4', phone: '+70000000000' }
const warehouse: BranchCard = { id: 'warehouse', name: 'Основной склад', city: 'Москва', address_line: 'Складская, 1', phone: '' }
const supplier: OrgItem = {
  organization: { id: 'supplier', type: 'supplier', name: 'Профснаб', published: true },
  branches: [warehouse],
  roles: ['owner'],
}
const newOrder: SupplierOrder = {
  id: 'new-order',
  status: 'submitted',
  destination_branch_id: salon.id,
  total_minor: 190_000,
  created_at: '2026-12-14T06:00:00Z',
  items: [{ product_id: 'p1', product_name: 'Маска', qty_ordered: 2, price_minor: 95_000 }],
}

function LocationLabel() {
  const { pathname, search } = useLocation()
  return <output data-testid="location">{pathname}{search}</output>
}

function renderPage(path = '/', role = 'supplier') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={role === 'supplier' ? <SupplierHomePage /> : <RepPage />} />
          <Route path="/supplier/orders" element={<SupplierOrdersPage />} />
          <Route path="/supplier/client-orders" element={<SupplierClientOrdersPage />} />
          <Route path="/supplier/products" element={<SupplierProductsPage />} />
          <Route path="/rep" element={<RepPage />} />
        </Routes>
        <LocationLabel />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mocks.api.mockReset()
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type Options = { method?: string; body?: Record<string, unknown> }

describe('Supplier workspace', () => {
  it('lets the supplier hand over a ready direct order without a branch delivery', async () => {
    let order = { ...newOrder, status: 'ready_for_dispatch', destination_branch_id: null }
    mocks.api.mockImplementation(async (path: string, options?: Options) => {
      if (path === '/v1/organizations/mine') return { items: [supplier] }
      if (path.startsWith('/v1/commerce/supplier-orders?')) return { items: [order] }
      if (path === '/v1/commerce/supplier-orders/new-order/transition') {
        order = { ...order, status: String(options?.body?.status) }
        return order
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    renderPage('/supplier/orders?stage=assembly&order=new-order')
    const modal = await screen.findByRole('dialog', { name: 'Сборка и доставка заказа' })
    fireEvent.click(await within(modal).findByRole('button', { name: 'Подтвердить передачу заказчику' }))
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/v1/commerce/supplier-orders/new-order/transition', {
      token: 'token', body: { status: 'completed' },
    }))
    expect(mocks.api.mock.calls.some(([path]) => path.endsWith('/delivery'))).toBe(false)
  })

  it('counts physical transit and opens a new order directly from the home preview', async () => {
    let order = { ...newOrder }
    const movingOrder = { ...newOrder, id: 'moving-order', status: 'picking' }
    mocks.api.mockImplementation(async (path: string, options?: Options) => {
      if (path === '/v1/organizations/mine') return { items: [supplier] }
      if (path.startsWith('/v1/commerce/supplier-orders?')) return { items: [order, movingOrder] }
      if (path === '/v1/branches/salon') return salon
      if (path === '/v1/commerce/supplier-orders/new-order/delivery') {
        return { id: 'new-delivery', order_id: order.id, status: 'pending' }
      }
      if (path === '/v1/commerce/supplier-orders/moving-order/delivery') {
        return { id: 'moving-delivery', order_id: movingOrder.id, status: 'in_transit' }
      }
      if (path === '/v1/commerce/supplier-orders/new-order/transition') {
        order = { ...order, status: String(options?.body?.status) }
        return order
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    renderPage()

    await screen.findByRole('heading', { name: supplier.organization.name })
    expect(await screen.findByRole('link', { name: '1 В пути' })).toHaveAttribute('href', '/supplier/orders?stage=delivery')
    expect(screen.getByRole('link', { name: 'Представители' })).toHaveAttribute('href', '/supplier/team')
    expect(screen.getByRole('link', { name: 'Статистика' })).toHaveAttribute('href', '/supplier/analytics')
    const preview = await screen.findByRole('region', { name: 'Новые заказы' })
    fireEvent.click(await within(preview).findByRole('link', { name: /Студия Линия/ }))
    const detail = await screen.findByRole('dialog', { name: 'Сборка и доставка заказа' })
    expect(screen.getByTestId('location')).toHaveTextContent('/supplier/orders?stage=new')
    expect(screen.getByTestId('location')).not.toHaveTextContent('order=')
    expect(within(detail).getByText('Маска · 2 шт')).toBeVisible()
    fireEvent.click(within(detail).getByRole('button', { name: 'Принять' }))
    expect(await within(detail).findByText('Статус заказа обновлён')).toBeVisible()
    expect(mocks.api).toHaveBeenCalledWith('/v1/commerce/supplier-orders/new-order/transition', {
      token: 'token', body: { status: 'confirmed' },
    })
    await waitFor(() => expect(within(detail).getByRole('button', { name: 'В сборку' })).toBeEnabled())
    fireEvent.click(within(detail).getByRole('button', { name: 'Закрыть' }))
    expect(await screen.findByText('Нет заказов на этом этапе')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Заказы клиентов' })).toHaveAttribute('href', '/supplier/client-orders')
    expect(screen.getByRole('link', { name: 'Регулярные поставки' })).toHaveAttribute('href', '/supplier/recurring')
  })

  it('does not retry organization creation if saving the optional phone fails', async () => {
    let created = false
    mocks.api.mockImplementation(async (path: string, options?: Options) => {
      if (path === '/v1/organizations/mine') return { items: created ? [supplier] : [] }
      if (path === '/v1/organizations' && options?.body?.type === 'supplier') {
        created = true
        return { organization: supplier.organization, branch: warehouse }
      }
      if (path === '/v1/branches/warehouse' && options?.method === 'PATCH') throw new Error('offline')
      if (path.startsWith('/v1/commerce/supplier-orders?')) return { items: [] }
      throw new Error(`Unexpected request: ${path}`)
    })
    renderPage()
    await screen.findByRole('heading', { name: 'Профиль поставщика' })
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: supplier.organization.name } })
    fireEvent.change(screen.getByLabelText('Город'), { target: { value: warehouse.city } })
    fireEvent.change(screen.getByLabelText('Адрес склада'), { target: { value: warehouse.address_line } })
    fireEvent.change(screen.getByLabelText('Телефон'), { target: { value: '+70000000000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Создать поставщика' }))

    await screen.findByRole('heading', { name: supplier.organization.name })
    expect(screen.getByRole('alert')).toHaveTextContent('телефон склада не сохранился')
    expect(mocks.api.mock.calls.filter(([url]) => url === '/v1/organizations')).toHaveLength(1)
  })

  it('keeps an existing overnight delivery window when saving its schedule', async () => {
    const planned = new Date(2026, 11, 14, 12).toISOString()
    const start = new Date(2026, 11, 14, 23, 30).toISOString()
    const end = new Date(2026, 11, 15, 0).toISOString()
    const delivery = { id: 'existing', status: 'scheduled', planned_delivery_at: planned, window_start: start, window_end: end }
    const path = '/v1/commerce/supplier-orders/new-order/delivery'
    mocks.api.mockImplementation(async (request: string) => {
      if (request === '/v1/organizations/mine') return { items: [supplier] }
      if (request.startsWith('/v1/commerce/supplier-orders?')) return { items: [{ ...newOrder, status: 'confirmed' }] }
      if (request === '/v1/branches/salon') return salon
      if (request === path || request === `${path}/schedule`) return delivery
      throw new Error(`Unexpected request: ${request}`)
    })
    renderPage('/supplier/orders?order=new-order')
    const modal = await screen.findByRole('dialog', { name: 'Сборка и доставка заказа' })
    expect(within(modal).queryByRole('button', { name: 'Подтвердить передачу заказчику' })).not.toBeInTheDocument()
    fireEvent.click(await within(modal).findByRole('button', { name: 'Обновить расписание' }))
    await within(modal).findByText('Расписание доставки сохранено')
    expect(mocks.api).toHaveBeenCalledWith(`${path}/schedule`, {
      token: 'token', method: 'PATCH',
      body: { planned_delivery_at: planned, window_start: start, window_end: end },
    })
  })

  it('filters catalog by article and exposes stock without a duplicate orders tab', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/v1/organizations/mine') return { items: [supplier] }
      if (path === '/v1/commerce/product-categories') return { items: [] }
      if (path.startsWith('/v1/commerce/products?')) return { items: [
        { id: 'one', name: 'Шампунь', brand: 'Проф', sku: 'SH-301', price_minor: 100_000, unit: 'pcs', published: true },
        { id: 'two', name: 'Маска', brand: 'Проф', sku: 'MK-301', price_minor: 200_000, unit: 'pcs', published: false },
      ] }
      throw new Error(`Unexpected request: ${path}`)
    })
    renderPage('/supplier/products')

    await screen.findByRole('link', { name: /Маска/ })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск товаров' }), { target: { value: 'SH-301' } })
    expect(screen.getByRole('link', { name: /Шампунь/ })).toHaveAttribute('href', '/supplier/products/one')
    expect(screen.queryByRole('link', { name: /Маска/ })).not.toBeInTheDocument()
    expect(screen.queryByText('В наличии')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Остатки' })).toHaveAttribute('href', '/warehouse')
    expect(screen.queryByRole('link', { name: 'Заказы' })).not.toBeInTheDocument()
  })
})

describe('Representative workspace', () => {
  it('lets the supplier assign a delivery only to an active representative', async () => {
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/v1/organizations/mine') return { items: [supplier] }
      if (path === '/v1/commerce/shop/supplier/orders?organization_id=supplier') return { items: [{
        id: 'order', status: 'picking', created_at: '2026-01-01', total_minor: 1200, items: [],
      }] }
      if (path === '/v1/organizations/supplier/representatives') return { items: [
        { id: 'profile1', user_id: 'user1', display_name: 'Ирина', active: true },
        { id: 'profile2', user_id: 'user2', display_name: 'Анна', active: false },
      ] }
      if (path === '/v1/commerce/shop/supplier/orders/order/transition') return { status: 'in_delivery' }
      throw new Error(`Unexpected request: ${path}`)
    })
    renderPage('/supplier/client-orders')
    await screen.findByRole('option', { name: 'Ирина' })
    expect(screen.queryByRole('option', { name: 'Анна' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Кто доставит заказ'), { target: { value: 'user1' } })
    fireEvent.click(screen.getByRole('button', { name: 'В доставку' }))
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/v1/commerce/shop/supplier/orders/order/transition', {
      method: 'POST', token: 'token', body: { status: 'in_delivery', rep_user_id: 'user1' },
    }))
  })

  it('keeps zero-delivered lines in a partial handover and limits payment to the goods delivered', async () => {
    const delivery = {
      id: 'order', order_number: 'SX-003', status: 'in_delivery', total_minor: 40000,
      items: [{ product_id: 'a', product_name: 'Маска', qty: 3, price_minor: 10000 },
        { product_id: 'b', product_name: 'Шампунь', qty: 1, price_minor: 10000 }],
    }
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/v1/organizations/mine') return { items: [{ ...supplier, roles: ['rep'] }] }
      if (path.startsWith('/v1/me/representative?')) return { organization_id: 'supplier', salon_branch_ids: [] }
      if (path === '/v1/commerce/rep/deliveries?organization_id=supplier') return { items: [delivery] }
      if (path === '/v1/commerce/rep/deliveries/order/complete') return { ...delivery, status: 'delivered' }
      if (path === '/v1/organizations/supplier/routes' || path === '/v1/organizations/supplier/tasks') return { items: [] }
      throw new Error(`Unexpected request: ${path}`)
    })
    renderPage('/rep')
    fireEvent.click(await screen.findByRole('button', { name: /SX-003/ }))
    fireEvent.click(screen.getByLabelText('Передать часть заказа'))
    const inputA = screen.getByLabelText('Передано — Маска')
    const inputB = screen.getByLabelText('Передано — Шампунь')
    const submit = screen.getByRole('button', { name: 'Подтвердить доставку' })
    fireEvent.change(inputB, { target: { value: '0' } })
    for (const bad of ['0', '3.001', '-1', '1.0001', '']) {
      fireEvent.change(inputA, { target: { value: bad } })
      expect(submit).toBeDisabled()
    }
    fireEvent.change(inputA, { target: { value: '1,5' } })
    fireEvent.click(screen.getByLabelText('Оплата получена'))
    fireEvent.change(screen.getByLabelText('Получено, ₽'), { target: { value: '150,01' } })
    expect(submit).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Получено, ₽'), { target: { value: '100' } })
    expect(screen.getByText(/Осталось получить/)).toBeVisible()
    fireEvent.click(submit)
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/v1/commerce/rep/deliveries/order/complete', {
      token: 'token', body: { items: [{ product_id: 'a', qty_delivered: 1.5 }, { product_id: 'b', qty_delivered: 0 }],
        note: '', amount_collected_minor: 10000, payment_received: true },
    }))
    expect(fulfillmentLines([{ qty: 3, qty_delivered: 1.5 }, { qty: 1, qty_delivered: 0 }]).map(line => line.actual)).toEqual([1.5, 0])
    expect(fulfillmentLines([{ qty: 3, qty_delivered: 0 }])[0].actual).toBe(3)
  })

  it('uses the rep supplier, opens salon and task details, and completes a paid delivery in context', async () => {
    const repSupplier = { ...supplier, organization: { ...supplier.organization, id: 'assigned-supplier' }, roles: ['rep'] }
    let task = { id: 'task', title: 'Визит к партнёру', branch_id: salon.id, status: 'open', description: 'Сверить список материалов' }
    let delivery = {
      id: 'delivery', order_number: 'SX-001', pickup_branch_id: salon.id, status: 'in_delivery',
      delivery_address: salon.address_line, payment_method: 'cash', total_minor: 132_050,
      items: [{ product_id: 'p1', product_name: 'Маска', qty: 1 }],
    }
    mocks.api.mockImplementation(async (path: string, options?: Options) => {
      if (path === '/v1/organizations/mine') return { items: [supplier, repSupplier] }
      if (path === '/v1/me/representative?organization_id=assigned-supplier') return { organization_id: 'assigned-supplier', salon_branch_ids: [salon.id] }
      if (path === '/v1/organizations/assigned-supplier/tasks') return { items: [task] }
      if (path === '/v1/organizations/assigned-supplier/routes') return { items: [] }
      if (path === '/v1/commerce/rep/deliveries?organization_id=assigned-supplier') return { items: [delivery] }
      if (path === '/v1/branches/salon') return salon
      if (path === '/v1/tasks/task/status') {
        task = { ...task, status: String(options?.body?.status) }
        return task
      }
      if (path === '/v1/commerce/rep/deliveries/delivery/complete') {
        delivery = { ...delivery, status: 'delivered' }
        return delivery
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    renderPage('/', 'rep')

    const salonsPanel = await screen.findByRole('region', { name: 'Мои салоны' })
    await within(salonsPanel).findByRole('button', { name: /Студия Линия/ })
    fireEvent.change(within(salonsPanel).getByRole('searchbox', { name: 'Найти салон' }), { target: { value: 'другой' } })
    expect(within(salonsPanel).getByText('Салоны не найдены.')).toBeVisible()
    fireEvent.click(within(salonsPanel).getByRole('button', { name: 'Очистить поиск' }))
    fireEvent.click(within(salonsPanel).getByRole('button', { name: /Студия Линия/ }))
    const salonDetail = await screen.findByRole('dialog', { name: 'Студия Линия' })
    expect(within(salonDetail).getByText(`Телефон салона: ${salon.phone}`)).toBeVisible()
    fireEvent.click(within(salonDetail).getByRole('button', { name: /Визит к партнёру/ }))
    const taskDetail = await screen.findByRole('dialog', { name: 'Визит к партнёру' })
    expect(within(taskDetail).getByText('Сверить список материалов')).toBeVisible()
    fireEvent.click(within(taskDetail).getByRole('button', { name: 'Начать задачу' }))
    await within(taskDetail).findByText('В работе')
    await waitFor(() => expect(within(taskDetail).getByRole('button', { name: 'Завершить задачу' })).toBeEnabled())
    fireEvent.click(within(taskDetail).getByRole('button', { name: 'Закрыть' }))

    const orderPanel = screen.getByRole('region', { name: 'Доставки' })
    fireEvent.click(within(orderPanel).getByRole('button', { name: /Заказ SX-001/ }))
    const detail = await screen.findByRole('dialog', { name: 'Заказ SX-001' })
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Оплата получена' }))
    expect(within(detail).getByRole('button', { name: 'Подтвердить доставку' })).toBeDisabled()
    fireEvent.change(within(detail).getByLabelText('Получено, ₽'), { target: { value: '1320,50' } })
    fireEvent.click(within(detail).getByRole('button', { name: 'Подтвердить доставку' }))

    expect(await within(orderPanel).findByText('Доставка подтверждена')).toBeVisible()
    expect(mocks.api).toHaveBeenCalledWith('/v1/commerce/rep/deliveries/delivery/complete', {
      token: 'token',
      body: { items: [{ product_id: 'p1', qty_delivered: 1 }], note: '', amount_collected_minor: 132_050, payment_received: true },
    })
    expect(within(orderPanel).queryByRole('button', { name: /Заказ SX-001/ })).not.toBeInTheDocument()
    expect(within(orderPanel).getByRole('link', { name: 'Склад и остатки' })).toHaveAttribute('href', '/warehouse')
    expect(screen.queryByRole('link', { name: /Деньги|Карта|Аналитика|Маркет/ })).not.toBeInTheDocument()
    expect(mocks.api.mock.calls.some(([path]) => String(path).includes('/rep/analytics'))).toBe(false)
  })
})
