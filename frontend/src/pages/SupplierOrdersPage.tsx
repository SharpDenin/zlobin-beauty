import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { queryOptions, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ApiError, apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { openConversation } from '@/features/messenger/api'
import { fetchBranch, paymentMethodLabel, useSupplierOrg, type OrderDelivery, type SupplierOrder } from '@/shared/lib/commerce'
import { formatMoney } from '@/shared/lib/money'
import {
  deliveryActionLabel,
  deliveryStatusLabel,
  paymentStatusLabel,
  statusBadgeClass,
  supplierOrderActionLabel,
  supplierOrderLabel,
} from '@/shared/lib/status'
import { AppIcon } from '@/shared/ui/AppIcon'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Modal } from '@/shared/ui/Modal'
import { TimeSelect } from '@/shared/ui/TimeSelect'
import './commercial-role.css'

export const supplierOrderStages = [
  { value: 'new', label: 'Новые' },
  { value: 'assembly', label: 'Сборка' },
  { value: 'delivery', label: 'В пути' },
] as const

type OrderStage = typeof supplierOrderStages[number]['value']
type QueueOrder = SupplierOrder & { created_by?: string }
type QueueRow = { order: QueueOrder; delivery?: OrderDelivery | null; stage: OrderStage | null }

const assemblyStatuses = new Set(['confirmed', 'processing', 'picking', 'ready_for_dispatch'])

function isMoving(status?: string) {
  return status === 'in_transit' || status === 'arrived' || status === 'in_delivery'
}

function stageFor(order: QueueOrder, delivery?: OrderDelivery | null): OrderStage | null {
  if (order.status === 'new' || order.status === 'submitted') return 'new'
  if (!assemblyStatuses.has(order.status) && !isMoving(order.status)) return null
  if (delivery?.status === 'delivered' || delivery?.status === 'cancelled' || delivery?.status === 'failed') return null
  if (isMoving(delivery?.status ?? order.status)) return 'delivery'
  return 'assembly'
}

function orderStatusText(status: string) {
  if (status === 'processing') return 'В обработке'
  if (status === 'ready_for_dispatch') return 'Готов к отгрузке'
  if (status === 'completed') return 'Доставка завершена'
  const label = supplierOrderLabel(status)
  return label === status ? 'Статус уточняется' : label
}

function deliveryQuery(id: string, token: string | null) {
  return queryOptions({
    queryKey: ['order-delivery', id],
    queryFn: async () => {
      try {
        return await apiRequest<OrderDelivery>(`/v1/commerce/supplier-orders/${id}/delivery`, { token })
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null
        throw error
      }
    },
    enabled: Boolean(token && id),
    retry: false,
  })
}

export function supplierOrdersTo(stage?: OrderStage, id?: string) {
  const params = new URLSearchParams()
  if (stage) params.set('stage', stage)
  if (id) params.set('order', id)
  return `/supplier/orders${params.size ? `?${params}` : ''}`
}

export function useSupplierOrderQueue(token: string | null, orgId?: string) {
  const orders = useQuery({
    queryKey: ['commerce-supplier-orders', 'supplier', orgId],
    queryFn: () => apiRequest<{ items: QueueOrder[] }>(
      `/v1/commerce/supplier-orders?organization_id=${orgId}&role=supplier`,
      { token },
    ),
    enabled: Boolean(token && orgId),
  })
  const items = orders.data?.items ?? []
  // The commercial status stays at picking/ready while the physical delivery is in transit.
  const tracked = items.filter((order) => order.destination_branch_id && (assemblyStatuses.has(order.status) || isMoving(order.status)))
  const deliveries = useQueries({ queries: tracked.map((order) => deliveryQuery(order.id, token)) })
  const byOrder = new Map(tracked.map((order, index) => [order.id, deliveries[index]?.data]))
  const rows: QueueRow[] = items.map((order) => {
    const delivery = byOrder.get(order.id)
    return { order, delivery, stage: stageFor(order, delivery) }
  })
  const deliveryError = deliveries.find((result) => result.isError && !result.data)?.error
  const deliveryLoading = deliveries.some((result) => result.isLoading)
  return { orders, rows, deliveryError, deliveryLoading }
}

function useOrderBranch(branchId: string | null | undefined, token: string | null) {
  return useQuery({
    queryKey: ['branch', branchId],
    queryFn: () => branchId ? fetchBranch(token, branchId) : null,
    enabled: Boolean(token && branchId),
  })
}

export function SupplierOrderListRow({ row, token, to, onOpen }: {
  row: QueueRow
  token: string | null
} & ({ to: string; onOpen?: never } | { to?: never; onOpen: () => void })) {
  const { order, delivery } = row
  const branch = useOrderBranch(order.destination_branch_id, token).data
  const movingStatus = isMoving(delivery?.status) ? delivery?.status : undefined
  const contents = (
    <>
      <span className="commercial-work-copy">
        <strong>{branch?.name || 'Заказ салона'}</strong>
        <span className="muted">{new Date(order.created_at).toLocaleString('ru-RU')} · Позиций: {order.items?.length ?? 0}</span>
      </span>
      <span className="commercial-work-meta">
        <strong>{formatMoney(order.total_minor)}</strong>
        <span className={`badge ${statusBadgeClass(movingStatus ?? order.status)}`}>
          {movingStatus ? deliveryStatusLabel(movingStatus) : orderStatusText(order.status)}
        </span>
      </span>
      <AppIcon name="chevronRight" size={18} />
    </>
  )
  return to
    ? <Link className="list-item commercial-work-row" to={to}>{contents}</Link>
    : <button className="list-item commercial-work-row" type="button" onClick={onOpen}>{contents}</button>
}

/** Commercial order machine only — physical progress lives on Delivery. */
const nextCommercialStatus: Record<string, string> = {
  new: 'confirmed',
  submitted: 'confirmed',
  confirmed: 'picking',
  processing: 'picking',
  picking: 'ready_for_dispatch',
}

const nextDeliveryAction: Record<string, { path: string; labelKey: string }> = {
  pending: { path: 'preparing', labelKey: 'preparing' },
  scheduled: { path: 'preparing', labelKey: 'preparing' },
  preparing: { path: 'in-transit', labelKey: 'in_transit' },
  in_transit: { path: 'arrived', labelKey: 'arrived' },
  arrived: { path: 'delivered', labelKey: 'delivered' },
}

type ScheduleDraft = {
  date: string
  windowStart: string
  windowEnd: string
}

export function SupplierOrdersPage() {
  const { accessToken } = useAuth()
  const { supplierOrgId, supplierOrg, orgs } = useSupplierOrg()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const { orders, rows, deliveryLoading, deliveryError } = useSupplierOrderQueue(accessToken, supplierOrgId)
  const stage = supplierOrderStages.find(({ value }) => value === params.get('stage'))?.value
  const selected = rows.find(({ order }) => order.id === selectedId)
  const visible = stage ? rows.filter((row) => row.stage === stage) : rows
  const waitingForStage = stage && stage !== 'new' && deliveryLoading

  useEffect(() => {
    const orderId = params.get('order')
    if (!orderId) return
    setSelectedId(orderId)
    const next = new URLSearchParams(params)
    next.delete('order')
    // Let the shared modal own the browser-back entry after following a home preview.
    setParams(next, { replace: true, preventScrollReset: true })
  }, [params, setParams])

  if (orgs.isLoading) return <main className="page"><div className="skeleton skeleton-card" aria-busy="true" /></main>
  if (orgs.isError && !supplierOrgId) {
    return <main className="page"><ErrorBanner error={orgs.error} fallbackTitle="Не удалось загрузить организацию" /></main>
  }
  if (!supplierOrgId) {
    return (
      <main className="page">
        <EmptyState title="Сначала создайте поставщика" text="После этого здесь будут доступны заказы салонов."
          action={<Link className="btn btn-primary" to="/">Настроить профиль поставщика</Link>} />
      </main>
    )
  }

  return (
    <main className="page stack commercial-workspace">
      <header className="stack-sm">
        <p className="eyebrow">{supplierOrg?.organization.name}</p>
        <h1>Входящие заказы</h1>
      </header>
      <section className="stack" aria-label="Заказы салонов">
        <div className="row between commercial-work-controls">
          <div className="row commercial-work-filters" role="group" aria-label="Статус заказа">
            {[{ value: undefined, label: 'Все' }, ...supplierOrderStages].map((filter) => (
              <button
                key={filter.label}
                type="button"
                className={`chip${stage === filter.value ? ' active' : ''}`}
                aria-pressed={stage === filter.value}
                onClick={() => setParams(filter.value ? { stage: filter.value } : {}, { replace: true, preventScrollReset: true })}
              >
                {filter.label === 'Сборка' ? 'Собираются' : filter.label}
              </button>
            ))}
          </div>
          <button className="btn btn-secondary" type="button" disabled={orders.isFetching}
            onClick={() => {
              void orders.refetch()
              void qc.invalidateQueries({ queryKey: ['order-delivery'] })
            }}>
            Обновить список
          </button>
        </div>
        {(orders.isLoading || waitingForStage) && <div className="skeleton skeleton-card" aria-busy="true" />}
        <ErrorBanner error={orders.error} fallbackTitle="Не удалось загрузить заказы" />
        <ErrorBanner error={deliveryError} fallbackTitle="Не удалось проверить статус некоторых доставок" />
        {selectedId && !selected && orders.isSuccess && <p className="state-box">Заказ не найден в этой организации.</p>}
        {!waitingForStage && !orders.isError && orders.data && visible.length === 0 && (
          <EmptyState title={stage ? 'Нет заказов на этом этапе' : 'Пока нет заказов салонов'}
            text={stage ? undefined : 'Когда салон оформит заказ, он появится здесь.'} />
        )}
        {!waitingForStage && visible.length > 0 && (
          <div className="list">
            {visible.map((row) => (
              <SupplierOrderListRow key={row.order.id} row={row} token={accessToken} onOpen={() => setSelectedId(row.order.id)} />
            ))}
          </div>
        )}
      </section>
      <section className="card stack-sm" aria-labelledby="supplier-other-orders">
        <h2 id="supplier-other-orders">Другие заказы</h2>
        <div className="row">
          <Link className="btn btn-secondary" to="/supplier/client-orders">Заказы клиентов</Link>
          <Link className="btn btn-secondary" to="/supplier/recurring">Регулярные поставки</Link>
        </div>
      </section>
      {selected && (
        <SupplierOrderDetails key={selected.order.id} order={selected.order} onClose={() => setSelectedId(null)}
          canMessageBuyer={Boolean(supplierOrg?.roles.includes('owner') && supplierOrg.organization.published !== false)} />
      )}
    </main>
  )
}

function SupplierOrderDetails({
  order, onClose, canMessageBuyer,
}: {
  order: QueueOrder
  onClose: () => void
  canMessageBuyer: boolean
}) {
  const { accessToken, user } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [scheduleDraft, setScheduleDraft] = useState<ScheduleDraft | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [ok, setOk] = useState<string | null>(null)
  const branch = useOrderBranch(order.destination_branch_id, accessToken).data
  const delivery = useQuery({ ...deliveryQuery(order.id, accessToken), enabled: Boolean(accessToken && order.destination_branch_id) })
  const next = nextCommercialStatus[order.status]
  const activeDelivery = order.status !== 'cancelled' ? delivery.data : null
  const deliveryNext = activeDelivery ? nextDeliveryAction[activeDelivery.status] : null
  const canSchedule = activeDelivery?.status === 'pending' || activeDelivery?.status === 'scheduled'
  const canMarkPaid = Boolean(order.payment_status && order.payment_status !== 'paid' && order.payment_status !== 'cancelled' && order.status !== 'cancelled')
  const canCancel = order.status === 'new' || order.status === 'submitted' || order.status === 'confirmed'

  async function refreshOrder(message: string) {
    setOk(message)
    setError(null)
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['commerce-supplier-orders'] }),
      qc.invalidateQueries({ queryKey: ['supplier-dashboard'] }),
      qc.invalidateQueries({ queryKey: ['order-delivery', order.id] }),
    ])
  }

  const transition = useMutation({
    mutationFn: (status: string) => apiRequest(`/v1/commerce/supplier-orders/${order.id}/transition`, {
      token: accessToken,
      body: { status },
    }),
    onSuccess: () => refreshOrder('Статус заказа обновлён'),
    onError: setError,
  })

  const deliveryTransition = useMutation({
    mutationFn: (path: string) => apiRequest(`/v1/commerce/supplier-orders/${order.id}/delivery/${path}`, { token: accessToken, method: 'POST' }),
    onSuccess: () => refreshOrder('Статус доставки обновлён'),
    onError: setError,
  })

  const markPaid = useMutation({
    mutationFn: () => apiRequest(`/v1/commerce/supplier-orders/${order.id}/mark-paid`, { token: accessToken, method: 'POST' }),
    onSuccess: () => refreshOrder('Оплата отмечена'),
    onError: setError,
  })

  const savedDate = activeDelivery?.planned_delivery_at || activeDelivery?.window_start
  const savedDraft: ScheduleDraft = {
    date: savedDate ? new Date(savedDate).toLocaleDateString('sv-SE') : '',
    windowStart: activeDelivery?.window_start ? orderTime(activeDelivery.window_start) : '10:00',
    windowEnd: activeDelivery?.window_end ? orderTime(activeDelivery.window_end) : '18:00',
  }
  const draft = scheduleDraft ?? savedDraft
  const scheduleDelivery = useMutation({
    mutationFn: () => {
      if (!draft.date) throw new ApiError('Укажите дату доставки', 'validation_error', 400)
      const start = draft.date === savedDraft.date && draft.windowStart === savedDraft.windowStart
        ? activeDelivery?.window_start : undefined
      const end = draft.date === savedDraft.date && draft.windowEnd === savedDraft.windowEnd
        ? activeDelivery?.window_end : undefined
      return apiRequest<OrderDelivery>(`/v1/commerce/supplier-orders/${order.id}/delivery/schedule`, {
        method: activeDelivery?.status === 'scheduled' ? 'PATCH' : 'POST',
        token: accessToken,
        body: {
          planned_delivery_at: new Date(`${draft.date}T12:00:00`).toISOString(),
          window_start: start || new Date(`${draft.date}T${draft.windowStart}:00`).toISOString(),
          window_end: end || new Date(`${draft.date}T${draft.windowEnd}:00`).toISOString(),
        },
      })
    },
    onSuccess: () => refreshOrder('Расписание доставки сохранено'),
    onError: setError,
  })

  const messageBuyer = useMutation({
    mutationFn: () => openConversation(accessToken, {
      type: 'master_supplier',
      master_user_id: order.created_by,
      supplier_organization_id: order.supplier_org_id,
    }),
    onSuccess: (chat) => navigate(`/messages/${chat.id}`),
    onError: setError,
  })

  const mutating = transition.isPending || scheduleDelivery.isPending || deliveryTransition.isPending || markPaid.isPending
  const run = (action: () => void) => {
    setError(null)
    setOk(null)
    action()
  }
  const canStartTransit = deliveryNext?.path !== 'in-transit' || assemblyStatuses.has(order.status) || order.status === 'in_transit'

  return (
    <Modal open onClose={() => { if (!mutating && !messageBuyer.isPending) onClose() }} title="Сборка и доставка заказа">
      <div className="row between">
        <strong>{branch?.name || 'Заказ салона'}</strong>
        <span className={`badge ${statusBadgeClass(order.status)}`}>{orderStatusText(order.status)}</span>
      </div>
      <p>{new Date(order.created_at).toLocaleString('ru-RU')} · {formatMoney(order.total_minor)}</p>
      {branch && <p>{[branch.city, branch.address_line].filter(Boolean).join(' · ')}</p>}
      {order.comment && <p>{order.comment}</p>}
      {Boolean(order.items?.length) && (
        <section className="stack-sm">
          <h3>Состав заказа</h3>
          <ul className="commercial-work-lines">
            {order.items?.map((item) => (
              <li key={item.product_id}>{item.product_name || 'Товар'} · {item.qty_ordered} шт</li>
            ))}
          </ul>
        </section>
      )}
      {(order.payment_method || order.payment_status) && (
        <p>{[order.payment_method && paymentMethodLabel(order.payment_method), order.payment_status && paymentStatusLabel(order.payment_status)].filter(Boolean).join(' · ')}</p>
      )}
      {delivery.isLoading && <div className="skeleton skeleton-line" aria-busy="true" />}
      <ErrorBanner error={delivery.error} fallbackTitle="Не удалось загрузить доставку" />
      {delivery.data && (
        <section className="stack-sm">
          <div className="row between">
            <h3>Доставка</h3>
            <span className={`badge ${statusBadgeClass(delivery.data.status)}`}>{deliveryStatusLabel(delivery.data.status)}</span>
          </div>
          {delivery.data.planned_delivery_at && (
            <p>{new Date(delivery.data.planned_delivery_at).toLocaleDateString('ru-RU')}
              {delivery.data.window_start && delivery.data.window_end && ` · ${orderTime(delivery.data.window_start)}–${orderTime(delivery.data.window_end)}`}
            </p>
          )}
          {delivery.data.comment && <p>{delivery.data.comment}</p>}
          {canSchedule && (
            <>
              <label className="field">
                <span>Дата доставки</span>
                <input type="date" value={draft.date} onChange={(e) => setScheduleDraft({ ...draft, date: e.target.value })} />
              </label>
              <div className="field-pair">
                <div className="field">
                  <label htmlFor="supplier-window-start">Окно с</label>
                  <TimeSelect id="supplier-window-start" value={draft.windowStart} onChange={(windowStart) => setScheduleDraft({ ...draft, windowStart })} />
                </div>
                <div className="field">
                  <label htmlFor="supplier-window-end">Окно до</label>
                  <TimeSelect id="supplier-window-end" value={draft.windowEnd} onChange={(windowEnd) => setScheduleDraft({ ...draft, windowEnd })} />
                </div>
              </div>
              <button className="btn btn-secondary" type="button" disabled={mutating || !draft.date}
                onClick={() => run(() => scheduleDelivery.mutate())}>
                {activeDelivery.status === 'scheduled' ? 'Обновить расписание' : 'Запланировать доставку'}
              </button>
            </>
          )}
        </section>
      )}
      <ErrorBanner error={error} fallbackTitle="Не удалось выполнить действие" />
      {ok && <p role="status" className="state-box success">{ok}</p>}
      <div className="row">
        {next && (
          <button className="btn btn-primary" type="button" disabled={mutating}
            onClick={() => run(() => transition.mutate(next))}>
            {supplierOrderActionLabel[next]}
          </button>
        )}
        {deliveryNext && canStartTransit && (
          <button className={`btn ${next ? 'btn-secondary' : 'btn-primary'}`} type="button" disabled={mutating}
            onClick={() => run(() => deliveryTransition.mutate(deliveryNext.path))}>
            {deliveryActionLabel[deliveryNext.labelKey]}
          </button>
        )}
        {canMarkPaid && (
          <button className="btn btn-secondary" type="button" disabled={mutating}
            onClick={() => run(() => markPaid.mutate())}>Отметить оплату</button>
        )}
        {canCancel && (
          <button className="btn btn-secondary" type="button" disabled={mutating}
            onClick={() => run(() => transition.mutate('cancelled'))}>Отменить заказ</button>
        )}
        {canMessageBuyer && order.created_by && order.supplier_org_id && order.created_by !== user?.id && (
          <button className="btn btn-secondary" type="button" disabled={mutating || messageBuyer.isPending}
            onClick={() => run(() => messageBuyer.mutate())}>Написать заказчику</button>
        )}
      </div>
    </Modal>
  )
}

function orderTime(value: string) {
  return new Date(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}
