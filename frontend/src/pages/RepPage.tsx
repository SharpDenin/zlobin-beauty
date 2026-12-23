import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { fetchBranch, paymentMethodLabel, useSupplierOrg } from '@/shared/lib/commerce'
import { formatOrderMoney } from '@/shared/lib/money'
import { clientOrderLabel, statusBadgeClass } from '@/shared/lib/status'
import { AppIcon } from '@/shared/ui/AppIcon'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Modal } from '@/shared/ui/Modal'
import { SearchField } from '@/shared/ui/SearchField'
import './commercial-role.css'

type Delivery = {
  id: string
  order_number?: string
  status: string
  total_minor: number
  delivery_address: string
  delivery_comment: string
  pickup_branch_id?: string | null
  payment_method?: string
  amount_collected_minor?: number
  items: Array<{ product_id: string; product_name: string; qty: number; price_minor: number }>
}

type RepTask = {
  id: string
  title: string
  status: string
  branch_id?: string | null
  due_at?: string | null
  description?: string
  expected_result?: string
  result_comment?: string
}

type RouteStop = {
  id: string
  kind: string
  sort_order: number
  eta_at?: string | null
  window_start?: string | null
  window_end?: string | null
  deadline_at?: string | null
  status?: string
  salon_name?: string
  address_line?: string
  city?: string
}

type RouteItem = { id: string; planned_date?: string; stops?: RouteStop[] | number }
type Selection = { kind: 'salon' | 'task' | 'delivery' | 'stop'; id: string }

const taskLabels: Record<string, string> = {
  open: 'Новая',
  overdue: 'Просрочена',
  in_progress: 'В работе',
  done: 'Выполнена',
  completed: 'Выполнена',
  cancelled: 'Отменена',
}

const stopLabels: Record<string, string> = {
  pending: 'Ожидает',
  en_route: 'В пути',
  arrived: 'На месте',
  done: 'Выполнена',
  completed: 'Выполнена',
  failed: 'Не выполнена',
  skipped: 'Пропущена',
}

const isActiveTask = ({ status }: RepTask) => status === 'open' || status === 'in_progress' || status === 'overdue'

export function collectedMinor(input: string) {
  const raw = input.trim()
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(raw)) return 0
  const [whole, cents = ''] = raw.split(/[.,]/)
  const value = Number(whole) * 100 + Number(cents.padEnd(2, '0'))
  return Number.isSafeInteger(value) ? value : 0
}

function WorkList({ children }: { children: ReactNode[] }) {
  const [expanded, setExpanded] = useState(false)
  return <div className="stack-sm">
    {expanded ? children : children.slice(0, 3)}
    {children.length > 3 && <button className="btn btn-ghost" type="button" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Свернуть' : `Показать ещё · ${children.length - 3}`}</button>}
  </div>
}

export function RepPage() {
  const { accessToken } = useAuth()
  const [selection, setSelection] = useState<Selection | null>(null)
  const [search, setSearch] = useState('')
  const [deliveryNotice, setDeliveryNotice] = useState(false)
  const { orgs, supplierOrgs } = useSupplierOrg()
  const supplierOrg = supplierOrgs.find(({ roles }) => roles.includes('rep'))
  const orgId = supplierOrg?.organization.id
  const profile = useQuery({
    queryKey: ['rep-profile', orgId],
    queryFn: () => apiRequest<{ organization_id: string; salon_branch_ids?: string[] }>(
      `/v1/me/representative?organization_id=${orgId}`, { token: accessToken }),
    enabled: Boolean(accessToken && orgId),
    retry: false,
  })
  const deliveries = useQuery({
    queryKey: ['rep-deliveries', orgId],
    queryFn: () => apiRequest<{ items: Delivery[] }>(`/v1/commerce/rep/deliveries?organization_id=${orgId}`, { token: accessToken }),
    enabled: Boolean(accessToken && orgId),
  })
  const tasks = useQuery({
    queryKey: ['rep-tasks', orgId],
    queryFn: () => apiRequest<{ items: RepTask[] }>(`/v1/organizations/${orgId}/tasks`, { token: accessToken }),
    enabled: Boolean(accessToken && orgId),
  })
  const routes = useQuery({
    queryKey: ['rep-routes', orgId],
    queryFn: () => apiRequest<{ items: RouteItem[] }>(`/v1/organizations/${orgId}/routes`, { token: accessToken }),
    enabled: Boolean(accessToken && orgId),
  })
  const taskItems = tasks.data?.items ?? []
  const deliveryItems = deliveries.data?.items ?? []
  const activeTasks = taskItems.filter(isActiveTask).sort((a, b) => (a.due_at || 'z').localeCompare(b.due_at || 'z'))
  const inDelivery = deliveryItems.filter((order) => order.status === 'in_delivery')
  // Resolve only salons referenced by work already assigned to this representative.
  const branchIds = [...new Set(
    [...(profile.data?.organization_id === orgId ? profile.data?.salon_branch_ids ?? [] : []),
      ...activeTasks.map((task) => task.branch_id), ...inDelivery.map((order) => order.pickup_branch_id)]
      .filter((id): id is string => Boolean(id)),
  )]
  const branchQueries = useQueries({
    queries: branchIds.map((id) => ({
      queryKey: ['branch', id],
      queryFn: () => fetchBranch(accessToken, id),
      enabled: Boolean(accessToken),
    })),
  })
  const salons = branchQueries.flatMap(({ data }) => data ? [data] : [])
  const branchError = profile.error ?? branchQueries.find((query) => query.isError)?.error
  const salonsLoading = profile.isLoading || tasks.isLoading || deliveries.isLoading || branchQueries.some((query) => query.isLoading)
  const salonQuery = search.trim().toLocaleLowerCase('ru-RU')
  const visibleSalons = salons.filter((salon) => (
    [salon.name, salon.city, salon.address_line].join(' ').toLocaleLowerCase('ru-RU').includes(salonQuery)
  ))
  const stops = (routes.data?.items ?? []).flatMap((route) => Array.isArray(route.stops)
    ? route.stops.map((stop) => ({ ...stop, day: route.planned_date?.slice(0, 10) ?? '' })) : [])
    .filter((stop) => !['done', 'completed', 'skipped', 'failed'].includes(stop.status ?? ''))
    .sort((a, b) => a.day.localeCompare(b.day) || a.sort_order - b.sort_order)

  const selectedSalon = selection?.kind === 'salon' ? salons.find((salon) => salon.id === selection.id) : undefined
  const selectedTask = selection?.kind === 'task' ? taskItems.find((task) => task.id === selection.id) : undefined
  const selectedDelivery = selection?.kind === 'delivery' ? deliveryItems.find((order) => order.id === selection.id) : undefined
  const selectedStop = selection?.kind === 'stop' ? stops.find((stop) => stop.id === selection.id) : undefined
  const closeDetails = () => setSelection(null)
  const salonName = (id?: string | null) => salons.find((salon) => salon.id === id)?.name

  if (orgs.isLoading) return <main className="page"><div className="skeleton skeleton-card" aria-busy="true" /></main>
  if (orgs.isError && !orgId) {
    return <main className="page"><ErrorBanner error={orgs.error} fallbackTitle="Не удалось загрузить организацию" /></main>
  }
  if (!orgId || !supplierOrg) {
    return <main className="page"><EmptyState title="Поставщик не назначен" text="Попросите поставщика назначить вас представителем." /></main>
  }

  function taskRow(task: RepTask, showSalon = true) {
    return (
      <RepRow key={task.id} title={task.title} subtitle={[showSalon && salonName(task.branch_id), task.due_at && dateTime(task.due_at)].filter(Boolean).join(' · ')}
        trailing={<TaskBadge task={task} />} onOpen={() => setSelection({ kind: 'task', id: task.id })} />
    )
  }

  function deliveryRow(order: Delivery, showSalon = true) {
    return (
      <RepRow key={order.id} testId={`rep-delivery-${order.id}`} title={deliveryTitle(order)}
        subtitle={showSalon ? salonName(order.pickup_branch_id) || order.delivery_address : undefined}
        trailing={<span className="badge badge-progress">{clientOrderLabel(order.status)}</span>}
        onOpen={() => {
          setDeliveryNotice(false)
          setSelection({ kind: 'delivery', id: order.id })
        }} />
    )
  }

  return (
    <main className="page stack commercial-workspace rep-workspace">
      <header className="commercial-hero">
        <div className="stack-sm">
          <h1>Торговый представитель</h1>
          <p>{supplierOrg.organization.name}</p>
        </div>
      </header>
      <div className="commercial-rep-layout">
        <section className="card stack commercial-work-panel" aria-labelledby="rep-salons">
          <h2 id="rep-salons">Мои салоны</h2>
          <SearchField value={search} onChange={setSearch} label="Найти салон" placeholder="Название или адрес" clearable />
          {salonsLoading && <div className="skeleton skeleton-line" aria-busy="true" />}
          <ErrorBanner error={branchError} fallbackTitle="Не удалось загрузить данные салонов" />
          {!salonsLoading && !branchError && !tasks.isError && !deliveries.isError && visibleSalons.length === 0 && (
            <p>{salonQuery ? 'Салоны не найдены.' : 'Салоны появятся здесь, когда вам назначат задачу или доставку.'}</p>
          )}
          {visibleSalons.length > 0 && (
            <WorkList key={salonQuery}>
              {visibleSalons.map((salon) => (
                <RepRow key={salon.id} title={salon.name}
                  subtitle={[salon.city, salon.address_line].filter(Boolean).join(' · ')}
                  onOpen={() => setSelection({ kind: 'salon', id: salon.id })} />
              ))}
            </WorkList>
          )}
        </section>
        <section className="card stack commercial-work-panel" aria-labelledby="rep-tasks">
          <h2 id="rep-tasks">Задачи</h2>
          {tasks.isLoading && <div className="skeleton skeleton-line" aria-busy="true" />}
          <ErrorBanner error={tasks.error} fallbackTitle="Не удалось загрузить задачи" />
          {tasks.isSuccess && activeTasks.length === 0 && <p>Открытых задач нет.</p>}
          {activeTasks.length > 0 && <WorkList>{activeTasks.map((task) => taskRow(task))}</WorkList>}
          <ErrorBanner error={routes.error} fallbackTitle="Не удалось загрузить остановки" />
          {stops.length > 0 && (
            <details className="commercial-route-stops">
              <summary>Остановки маршрута · {stops.length}</summary>
              <div className="stack-sm">
                {stops.map((stop) => (
                  <RepRow key={stop.id} testId={`rep-stop-${stop.id}`} title={stopTitle(stop)} subtitle={[stop.day.split('-').reverse().join('.'), stopWindow(stop)].filter(Boolean).join(' · ')}
                    trailing={<span className="badge badge-default">{stopLabels[stop.status ?? 'pending'] ?? 'Статус уточняется'}</span>}
                    onOpen={() => setSelection({ kind: 'stop', id: stop.id })} />
                ))}
              </div>
            </details>
          )}
        </section>
      </div>

      <section className="card stack commercial-work-panel" aria-labelledby="rep-deliveries">
        <div className="row between">
          <h2 id="rep-deliveries">Доставки</h2>
          <Link className="btn btn-secondary" to="/warehouse" data-testid="rep-warehouse-link">Склад и остатки</Link>
        </div>
        {deliveryNotice && <p className="state-box success" role="status">Доставка подтверждена</p>}
        <ErrorBanner error={deliveries.error} fallbackTitle="Не удалось загрузить доставки" />
        {deliveries.isLoading && <div className="skeleton skeleton-line" aria-busy="true" />}
        {deliveries.isSuccess && inDelivery.length === 0 && <p>Нет заказов в доставке.</p>}
        {inDelivery.length > 0 && <WorkList>{inDelivery.map((order) => deliveryRow(order))}</WorkList>}
      </section>

      {selectedSalon && (
        <Modal open onClose={closeDetails} title={selectedSalon.name}>
          <p>{[selectedSalon.city, selectedSalon.address_line].filter(Boolean).join(' · ')}</p>
          {selectedSalon.phone && <p>Телефон салона: {selectedSalon.phone}</p>}
          <h3>Задачи и доставки</h3>
          {activeTasks.filter((task) => task.branch_id === selectedSalon.id).map((task) => taskRow(task, false))}
          {inDelivery.filter((order) => order.pickup_branch_id === selectedSalon.id).map((order) => deliveryRow(order, false))}
          {!activeTasks.some((task) => task.branch_id === selectedSalon.id) && !inDelivery.some((order) => order.pickup_branch_id === selectedSalon.id) && (
            <p>Нет открытых задач и доставок.</p>
          )}
        </Modal>
      )}
      {selectedTask && (
        <RepTaskDetails key={selectedTask.id} task={selectedTask} branchName={salonName(selectedTask.branch_id)} orgId={orgId} onClose={closeDetails} />
      )}
      {selectedDelivery && (
        <RepDeliveryDetails key={selectedDelivery.id} order={selectedDelivery} branchName={salonName(selectedDelivery.pickup_branch_id)}
          orgId={orgId} onClose={closeDetails} onCompleted={() => { setDeliveryNotice(true); closeDetails() }} />
      )}
      {selectedStop && <RepStopDetails key={selectedStop.id} stop={selectedStop} orgId={orgId} onClose={closeDetails} />}
    </main>
  )
}

function RepRow({
  title, subtitle, trailing, onOpen, testId,
}: {
  title: string; subtitle?: string; trailing?: ReactNode; onOpen: () => void; testId?: string
}) {
  return (
    <button className="list-item commercial-work-row" data-testid={testId} type="button" onClick={onOpen}>
      <span className="commercial-work-copy">
        <strong>{title}</strong>
        {subtitle && <span className="muted">{subtitle}</span>}
      </span>
      {trailing && <span className="commercial-work-meta">{trailing}</span>}
      <AppIcon name="chevronRight" size={18} />
    </button>
  )
}

function TaskBadge({ task }: { task: RepTask }) {
  const overdue = task.status === 'overdue'
    || (isActiveTask(task) && Boolean(task.due_at && new Date(task.due_at).getTime() < Date.now()))
  return (
    <span className={`badge ${overdue ? 'badge-danger' : statusBadgeClass(task.status)}`}>
      {overdue ? 'Просрочена' : taskLabels[task.status] ?? 'Статус уточняется'}
    </span>
  )
}

function RepTaskDetails({ task, branchName, orgId, onClose }: {
  task: RepTask; branchName?: string; orgId: string; onClose: () => void
}) {
  const { accessToken } = useAuth()
  const qc = useQueryClient()
  const [comment, setComment] = useState(task.result_comment ?? '')
  const update = useMutation({
    mutationFn: (status: 'in_progress' | 'done') => apiRequest<RepTask>(`/v1/tasks/${task.id}/status`, {
      token: accessToken,
      body: { status, comment: comment.trim() },
    }),
    onSuccess: async (result) => {
      qc.setQueryData<{ items: RepTask[] }>(['rep-tasks', orgId], (old) => old && ({
        items: old.items.map((row) => row.id === task.id ? result : row),
      }))
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['rep-tasks', orgId] }),
        qc.invalidateQueries({ queryKey: ['planner-field-tasks', orgId] }),
        qc.invalidateQueries({ queryKey: ['supplier-reps', orgId] }),
      ])
    },
  })
  const open = isActiveTask(task)
  const titleLine = [branchName, task.due_at && dateTime(task.due_at)].filter(Boolean).join(' · ')
  return (
    <Modal open onClose={() => { if (!update.isPending) onClose() }} title={task.title}>
      <div className="row"><TaskBadge task={task} />{titleLine && <p>{titleLine}</p>}</div>
      {task.description && <p>{task.description}</p>}
      {task.expected_result && <p>Ожидаемый результат: {task.expected_result}</p>}
      <ErrorBanner error={update.error} fallbackTitle="Не удалось обновить задачу" />
      {update.isSuccess && <p role="status" className="state-box success">Статус задачи обновлён</p>}
      {open ? (
        <>
          <label className="field">
            <span>Комментарий к задаче</span>
            <textarea value={comment} onChange={(event) => setComment(event.target.value)} rows={2} />
          </label>
          <div className="row">
            {task.status !== 'in_progress' && (
              <button className="btn btn-secondary" type="button" disabled={update.isPending} onClick={() => update.mutate('in_progress')}>Начать задачу</button>
            )}
            <button className="btn btn-primary" type="button" disabled={update.isPending} onClick={() => update.mutate('done')}>Завершить задачу</button>
          </div>
        </>
      ) : task.result_comment && <p>{task.result_comment}</p>}
    </Modal>
  )
}

function RepDeliveryDetails({ order, branchName, orgId, onClose, onCompleted }: {
  order: Delivery; branchName?: string; orgId: string; onClose: () => void; onCompleted: () => void
}) {
  const { accessToken } = useAuth()
  const qc = useQueryClient()
  const [comment, setComment] = useState('')
  const [received, setReceived] = useState(false)
  const [amount, setAmount] = useState('')
  const [partial, setPartial] = useState(false)
  const [quantities, setQuantities] = useState<Record<string, string>>({})
  const lines = order.items.map((item) => {
    const raw = partial ? quantities[item.product_id] ?? String(item.qty) : String(item.qty)
    const qty = /^\d+(?:[.,]\d{1,3})?$/.test(raw.trim()) ? Number(raw.replace(',', '.')) : NaN
    return { ...item, raw, qty, ordered: item.qty, valid: Number.isFinite(qty) && qty >= 0 && qty <= item.qty }
  })
  const validLines = lines.every((line) => line.valid) && lines.some((line) => line.qty > 0)
  const deliveredMinor = partial
    ? lines.reduce((sum, line) => sum + Math.round(line.qty * line.price_minor), 0)
    : order.total_minor
  const validTotal = validLines && Number.isSafeInteger(deliveredMinor)
  const amountMinor = collectedMinor(amount)
  const canConfirm = order.status === 'in_delivery' && validTotal
    && (!received || (amountMinor > 0 && amountMinor <= deliveredMinor))
  const complete = useMutation({
    mutationFn: () => apiRequest<Delivery>(`/v1/commerce/rep/deliveries/${order.id}/complete`, {
      token: accessToken,
      body: {
        items: lines.map((item) => ({ product_id: item.product_id, qty_delivered: item.qty })),
        note: comment.trim(),
        amount_collected_minor: received ? amountMinor : 0,
        payment_received: received,
      },
    }),
    onSuccess: (updated) => {
      qc.setQueryData<{ items: Delivery[] }>(['rep-deliveries', orgId], (old) => old && ({
        items: old.items.map((item) => item.id === order.id ? updated : item),
      }))
      void qc.invalidateQueries({ queryKey: ['rep-deliveries', orgId] })
      void qc.invalidateQueries({ queryKey: ['supplier-client-orders', orgId] })
      void qc.invalidateQueries({ queryKey: ['commerce-stock'] })
      void qc.invalidateQueries({ queryKey: ['commerce-movements'] })
      void qc.invalidateQueries({ queryKey: ['salon-pickup'] })
      onCompleted()
    },
  })
  return (
    <Modal open onClose={() => { if (!complete.isPending) onClose() }} title={deliveryTitle(order)}>
      {branchName && <strong>{branchName}</strong>}
      {order.delivery_address && <p>{order.delivery_address}</p>}
      {order.delivery_comment && <p>{order.delivery_comment}</p>}
      <div className="row between">
        <strong role="status">{validTotal ? `К оплате ${formatOrderMoney(deliveredMinor)}` : 'Проверьте количество'}</strong>
        {order.payment_method && <p>{paymentMethodLabel(order.payment_method)}</p>}
      </div>
      {order.status === 'in_delivery' && (
        <label className="field-check">
          <input type="checkbox" checked={partial} disabled={complete.isPending}
            onChange={(event) => setPartial(event.target.checked)} />
          <span>Передать часть заказа</span>
        </label>
      )}
      {partial ? (
        <div className="stack-sm">
          <p className="muted">Укажите переданное количество. Остальные товары останутся на складе поставщика.</p>
          {lines.map((line) => (
            <label key={line.product_id} className="field">
              <span>{line.product_name} · из {line.ordered}</span>
              <input inputMode="decimal" aria-label={`Передано — ${line.product_name}`} value={line.raw}
                aria-invalid={!line.valid} disabled={complete.isPending}
                onChange={(event) => setQuantities({ ...quantities, [line.product_id]: event.target.value })} />
              {!line.valid && <small role="alert">Укажите от 0 до {line.ordered} с точностью до тысячных.</small>}
            </label>
          ))}
          {lines.every((line) => line.qty === 0) && <small role="alert">Укажите хотя бы один переданный товар.</small>}
        </div>
      ) : (
        <ul className="commercial-work-lines">
          {order.items.map((item) => <li key={item.product_id}>{item.product_name} · {item.qty} шт</li>)}
        </ul>
      )}
      <ErrorBanner error={complete.error} fallbackTitle="Не удалось подтвердить доставку" />
      {order.status === 'in_delivery' && (
        <form className="stack" onSubmit={(event) => { event.preventDefault(); if (canConfirm && !complete.isPending) complete.mutate() }}>
          <label className="field">
            <span>Комментарий к доставке</span>
            <textarea value={comment} onChange={(event) => setComment(event.target.value)} rows={2} />
          </label>
          <label className="field-check">
            <input type="checkbox" checked={received} onChange={(event) => setReceived(event.target.checked)} />
            <span>Оплата получена</span>
          </label>
          {received && (
            <label className="field">
              <span>Получено, ₽</span>
              <input inputMode="decimal" aria-label="Получено, ₽" value={amount} onChange={(event) => setAmount(event.target.value)} required />
              {amount && validTotal && !canConfirm && <small role="alert">Укажите сумму от 0,01 ₽ до {formatOrderMoney(deliveredMinor)}.</small>}
              {canConfirm && amountMinor < deliveredMinor && <small>Осталось получить {formatOrderMoney(deliveredMinor - amountMinor)}</small>}
            </label>
          )}
          <button type="submit" className="btn btn-primary" disabled={complete.isPending || !canConfirm}>
            {complete.isPending ? 'Подтверждаем…' : 'Подтвердить доставку'}
          </button>
        </form>
      )}
    </Modal>
  )
}

function RepStopDetails({ stop, orgId, onClose }: { stop: RouteStop; orgId: string; onClose: () => void }) {
  const { accessToken } = useAuth()
  const qc = useQueryClient()
  const update = useMutation({
    mutationFn: (status: string) => apiRequest(`/v1/organizations/${orgId}/routes/stops/${stop.id}/status`, {
      token: accessToken, body: { status },
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rep-routes', orgId] }),
  })
  return (
    <Modal open onClose={() => { if (!update.isPending) onClose() }} title={stopTitle(stop)}>
      <p>{[stop.city, stop.address_line, stopWindow(stop)].filter(Boolean).join(' · ')}</p>
      <div><span className="badge badge-default">{stopLabels[stop.status ?? 'pending'] ?? 'Статус уточняется'}</span></div>
      {stop.deadline_at && <p>Срок: {dateTime(stop.deadline_at)}</p>}
      <ErrorBanner error={update.error} fallbackTitle="Не удалось обновить остановку" />
      {update.isSuccess && <p className="state-box success" role="status">Статус остановки обновлён</p>}
      <div className="row">
        {(!stop.status || stop.status === 'pending') && <button className="btn btn-secondary" type="button" disabled={update.isPending} onClick={() => update.mutate('en_route')}>Начать</button>}
        {stop.status === 'en_route' && <button className="btn btn-secondary" type="button" disabled={update.isPending} onClick={() => update.mutate('arrived')}>На месте</button>}
        <button className="btn btn-primary" type="button" disabled={update.isPending} onClick={() => update.mutate('done')}>Выполнено</button>
        <button className="btn btn-secondary" type="button" disabled={update.isPending} onClick={() => update.mutate('failed')}>Не удалось</button>
      </div>
    </Modal>
  )
}

function deliveryTitle(order: Delivery) {
  return order.order_number ? `Заказ ${order.order_number}` : order.items[0]?.product_name || 'Заказ в доставке'
}

function dateTime(value: string) {
  return new Date(value).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })
}

function stopTitle(stop: RouteStop) {
  return stop.salon_name || (stop.kind === 'delivery' ? 'Доставка' : stop.kind === 'salon_visit' ? 'Визит в салон' : 'Остановка')
}

function stopWindow(stop: RouteStop) {
  const time = (value: string) => new Date(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  if (stop.window_start && stop.window_end) return `${time(stop.window_start)}–${time(stop.window_end)}`
  return stop.eta_at ? `Ожидаемое время: ${time(stop.eta_at)}` : ''
}
