import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { normalizeError } from '@/shared/lib/app-error'
import { formatMoney } from '@/shared/lib/money'
import { appointmentStatusLabel } from '@/shared/lib/status'
import { formatLocalInTimezone, isoToDatetimeLocal } from '@/shared/lib/time'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { CalendarClientSearch } from '@/pages/CalendarClientSearch'
import { Modal } from '@/shared/ui/Modal'
import { bookingStartIso, type BookingClient, type BookingMaster } from '@/pages/calendar-booking'

type Props = {
  token: string | null
  initialStart: string
  timezone: string
  clients: BookingClient[]
  clientsLoading: boolean
  clientsError: unknown
  retryClients: () => void
  masters: BookingMaster[]
  initialMasterUserId?: string
  clientCardId?: string
  managed?: { organizationId: string; branchId: string; label: string }
  manual?: boolean
  onClose: () => void
}

type BookingCatalog = {
  master: {
    id: string
    user_id?: string
    display_name: string
    organization_id?: string | null
    branch_id?: string | null
    published?: boolean
  }
  services: Array<{
    id: string
    name: string
    organization_id?: string
    duration_minutes?: number
    price_minor?: number
    currency?: string
    booking_mode?: string
    published?: boolean
    archived_at?: string | null
  }>
}

export function CalendarBookingDialog({
  token, initialStart, timezone, clients, clientsLoading, clientsError, retryClients,
  masters, initialMasterUserId, clientCardId, managed, manual = false, onClose,
}: Props) {
  const qc = useQueryClient()
  const [serviceId, setServiceId] = useState('')
  const [serviceQuery, setServiceQuery] = useState('')
  const [showServices, setShowServices] = useState(false)
  const [masterId, setMasterId] = useState(initialMasterUserId ?? (masters.length === 1 ? masters[0].userId : ''))
  const [chosenClient, setChosenClient] = useState<BookingClient | null>()
  const [note, setNote] = useState('')
  const [start, setStart] = useState(initialStart)
  const retry = useRef<{ payload: string; key: string } | null>(null)
  const ambiguousWrite = useRef<string | null>(null)
  const master = masters.find((item) => item.userId === masterId) ?? (masters.length === 1 ? masters[0] : undefined)
  const catalog = useQuery({
    queryKey: ['calendar-booking-catalog', master?.userId, managed?.organizationId, managed?.branchId],
    queryFn: () => apiRequest<BookingCatalog>(
      managed ? `/v1/masters/${encodeURIComponent(master!.userId)}` : '/v1/me/master',
      { token },
    ),
    enabled: Boolean(token && master),
    retry: false,
  })
  const profile = catalog.data?.master
  const canBookMaster = Boolean(master && profile?.id && profile.published !== false
    && (!profile.user_id || profile.user_id === master.userId)
    && (!managed || (profile.organization_id === managed.organizationId && profile.branch_id === managed.branchId)))
  const services = (canBookMaster ? catalog.data?.services ?? [] : []).filter((service) =>
    service.booking_mode !== 'fixed_window' && service.published !== false && !service.archived_at
      && (!managed || service.organization_id === managed.organizationId))
  const service = services.find((item) => item.id === serviceId)
  const duration = service?.duration_minutes
  const serviceHistory = useQuery({
    queryKey: ['calendar-service-history', master?.userId, managed?.organizationId],
    queryFn: () => {
      const params = new URLSearchParams({ service_master_id: master!.userId })
      if (managed) params.set('organization_id', managed.organizationId)
      return apiRequest<{ items: string[] }>(`/v1/planner/titles?${params}`, { token })
    },
    enabled: Boolean(token && canBookMaster),
    retry: false,
  })
  // Only rank the current bookable catalog. A historical title cannot bring
  // back a removed service or change the service id, price or duration.
  const recent = new Map((serviceHistory.data?.items ?? []).map((name, index) => [name.toLocaleLowerCase('ru'), index]))
  const rank = (name: string) => recent.get(name.trim().toLocaleLowerCase('ru')) ?? Infinity
  const serviceMatches = services.filter(item =>
    item.name.toLocaleLowerCase('ru').includes(serviceQuery.trim().toLocaleLowerCase('ru')))
    .sort((a, b) => rank(a.name) - rank(b.name))

  const fromList = clients.find((client) => clientCardId && (client.id === clientCardId || client.user_id === clientCardId))
  const card = useQuery({
    queryKey: ['calendar-booking-client', clientCardId, managed?.organizationId, master?.userId],
    queryFn: () => apiRequest<BookingClient>(`/v1/clients/id/${encodeURIComponent(clientCardId!)}`, { token }),
    enabled: Boolean(token && clientCardId && !fromList),
    retry: false,
  })
  const linkedClient = fromList ?? card.data
  const initialClient = linkedClient?.user_id && (!managed || linkedClient.organization_id === managed.organizationId
    || (fromList && !linkedClient.organization_id))
    ? linkedClient : undefined
  const availableClients = clients.filter(client => !managed || !client.organization_id || client.organization_id === managed.organizationId)
  const candidate = chosenClient === undefined ? initialClient : chosenClient
  const selectedClient = candidate && candidate.user_id !== master?.userId ? candidate : undefined
  const clientId = selectedClient?.user_id ?? ''

  const startsAt = bookingStartIso(start, timezone)
  const startsFuture = Boolean(startsAt && Date.parse(startsAt) > Date.now())
  const startDay = start.slice(0, 10)
  const availability = useQuery({
    queryKey: ['slots', 'calendar-booking', master?.userId, startDay, duration, timezone],
    queryFn: () => {
      const params = new URLSearchParams({ date: startDay, duration_minutes: String(duration), timezone })
      return apiRequest<{ items: Array<{ starts_at: string }> }>(
        `/v1/masters/${encodeURIComponent(master!.userId)}/slots?${params}`, { token },
      )
    },
    enabled: Boolean(token && !manual && canBookMaster && duration && startsFuture),
    retry: false,
  })
  const futureSlots = (availability.data?.items ?? []).filter((slot) => Date.parse(slot.starts_at) > Date.now())
  const slotAvailable = futureSlots.some((slot) => Date.parse(slot.starts_at) === Date.parse(startsAt ?? ''))
  const shownSlots = futureSlots.slice(0, 6)
  const expectedDuration = duration ?? 60
  const estimatedEnd = startsAt
    ? formatLocalInTimezone(new Date(Date.parse(startsAt) + expectedDuration * 60_000).toISOString(), timezone, { dateStyle: 'medium', timeStyle: 'short' })
    : null
  const body = {
    master_id: profile?.id,
    client_user_id: clientId,
    service_id: serviceId,
    starts_at: startsAt,
    booked_for_note: note.trim() || undefined,
    ...(manual ? { source: 'manual_entry', complete_now: true } : {}),
  }
  const payload = JSON.stringify(body)
  const retrySameWrite = ambiguousWrite.current === payload
  const canSubmit = Boolean(token && canBookMaster && selectedClient && service && startsAt
    && (retrySameWrite || (manual ? !startsFuture : startsFuture && slotAvailable && !availability.isFetching && !availability.isError)))

  const submit = useMutation({
    mutationFn: (signature: string) => {
      if (!canSubmit || !profile?.id || !startsAt) throw new Error('Проверьте поля и время записи')
      if (retry.current?.payload !== signature) retry.current = { payload: signature, key: crypto.randomUUID() }
      return apiRequest<{ id: string; status: string }>('/v1/appointments', { token, body, idempotencyKey: retry.current.key })
    },
    onSuccess: () => {
      ambiguousWrite.current = null
      void qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
      void qc.invalidateQueries({ queryKey: ['calendar-service-history', master?.userId] })
      void qc.invalidateQueries({ queryKey: ['appointments'] })
      void qc.invalidateQueries({ queryKey: ['owner-start-appointments'] })
      void qc.invalidateQueries({ queryKey: ['slots'] })
      if (manual) {
        void qc.invalidateQueries({ queryKey: ['clients'] })
        void qc.invalidateQueries({ queryKey: ['clients-mine'] })
        void qc.invalidateQueries({ queryKey: ['calendar-clients'] })
      }
    },
    onError: (error, signature) => {
      const { kind, status } = normalizeError(error)
      ambiguousWrite.current = kind === 'network' || status >= 500 ? signature : null
      if (!manual && status === 409) void availability.refetch()
    },
  })

  return (
    <Modal open onClose={() => { if (!submit.isPending) onClose() }}
      title={submit.data ? (manual ? 'Визит внесён' : 'Запись создана') : (manual ? 'Внести завершённый визит' : 'Новая запись')}>
      {submit.data ? (
        <div className="stack">
          <p role="status">{appointmentStatusLabel(submit.data.status)}</p>
          <Link className="btn btn-primary" to={`/appointments/${submit.data.id}`}>Открыть запись</Link>
          <button type="button" className="btn btn-ghost" onClick={onClose}>В календарь</button>
        </div>
      ) : (
        <form className="stack calendar-booking-form" data-testid={manual ? 'manual-appointment-form' : 'calendar-booking-form'} onSubmit={(event) => {
          event.preventDefault()
          if (!submit.isPending && canSubmit) submit.mutate(payload)
        }}>
          {manual && <p className="muted">Визит вне приложения сохранится как завершённый.</p>}
          {managed && <p className="muted">Филиал: {managed.label}</p>}
          {managed ? (
            <div className="field">
              <label htmlFor="calendar-booking-master">Мастер *</label>
              <select id="calendar-booking-master" value={master?.userId ?? ''} required disabled={submit.isPending}
                onChange={(event) => {
                  setMasterId(event.target.value)
                  setServiceId('')
                  setServiceQuery('')
                  setShowServices(false)
                  submit.reset()
                }}>
                <option value="">Выберите мастера</option>
                {masters.map((item) => <option key={item.userId} value={item.userId}>{item.name}</option>)}
              </select>
            </div>
          ) : <p className="muted">Мастер: {profile?.display_name || master?.name || 'Ваш профиль'}</p>}
          {catalog.isError && <ErrorBanner error={catalog.error} fallbackTitle="Не удалось загрузить услуги" />}
          {master && catalog.isSuccess && (!canBookMaster || !services.length) && (
            <p className="state-box">У выбранного мастера нет услуг, доступных для этой записи.</p>
          )}
          {clientsError ? (
            <div className="stack-sm">
              <ErrorBanner error={clientsError} fallbackTitle="Не удалось загрузить клиентов" />
              <button type="button" className="btn btn-secondary" onClick={retryClients}>Повторить загрузку клиентов</button>
            </div>
          ) : null}
          {clientCardId && !clientsLoading && !card.isLoading && !initialClient && !selectedClient && (
            <p className="muted" role="status">Клиент из карточки недоступен для этой записи. Воспользуйтесь поиском.</p>
          )}
          <CalendarClientSearch
            clients={availableClients} masterId={master?.userId} selected={selectedClient}
            manual={manual} loading={clientsLoading || card.isLoading} disabled={submit.isPending}
            onSelect={client => { setChosenClient(client); submit.reset() }}
          />
          <div className="field" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setShowServices(false)
          }}>
            <label htmlFor="calendar-booking-service">Услуга *</label>
            <div className="calendar-search-line">
              <input id="calendar-booking-service" data-testid={manual ? 'manual-service' : undefined}
                type="search" autoComplete="off" disabled={submit.isPending || !services.length} required
                placeholder={catalog.isLoading ? 'Загружаем услуги…' : 'Название услуги'} value={service?.name ?? serviceQuery}
                onFocus={event => {
                  if (service) event.currentTarget.select()
                  setShowServices(true)
                }}
                onClick={() => setShowServices(true)}
                onChange={event => {
                  setServiceId('')
                  setServiceQuery(event.target.value)
                  setShowServices(true)
                  submit.reset()
                }} />
              <button type="button" className="btn btn-secondary btn-compact" aria-expanded={showServices}
                aria-label="Показать услуги" disabled={submit.isPending || !services.length}
                onMouseDown={event => event.preventDefault()} onClick={() => {
                  if (serviceQuery) setServiceQuery('')
                  setShowServices(!showServices || Boolean(serviceQuery))
                }}>Все</button>
            </div>
            {showServices && (serviceMatches.length ? (
              <div className="calendar-choice-list" role="group" aria-label="Доступные услуги">
                {serviceMatches.map(item => (
                  <button type="button" className="btn btn-ghost" key={item.id} disabled={submit.isPending}
                    onMouseDown={event => event.preventDefault()} onClick={() => {
                      setServiceId(item.id)
                      setServiceQuery('')
                      setShowServices(false)
                      submit.reset()
                    }}>
                    <span>{item.name}
                      {item.duration_minutes ? ` · ${item.duration_minutes} мин` : ''}
                      {Number.isFinite(rank(item.name)) && <small className="muted"> · Недавно</small>}
                    </span>
                  </button>
                ))}
              </div>
            ) : <small className="muted" role="status">Такой услуги у мастера нет.</small>)}
          </div>
          <div className="field">
            <label htmlFor="calendar-booking-start">Дата и время *</label>
            <input id="calendar-booking-start" data-testid={manual ? 'manual-starts' : undefined} type="datetime-local" value={start}
              onChange={(event) => { setStart(event.target.value); submit.reset() }} disabled={submit.isPending} required />
            <small className="muted">По местному времени расписания</small>
          </div>
          {estimatedEnd && (
            <p className="muted">
              Окончание: {estimatedEnd} · {expectedDuration} мин{!duration ? ' (до выбора услуги)' : ''}
              {typeof service?.price_minor === 'number' ? ` · ${formatMoney(service.price_minor, service.currency)}` : ''}
            </p>
          )}
          {start && !startsAt && <p className="muted" role="status">Укажите допустимую дату и время по расписанию.</p>}
          {startsAt && (manual ? startsFuture : !startsFuture) && (
            <p className="muted" role="status">{manual ? 'Для завершённого визита укажите прошедшее время.' : 'Для новой записи выберите будущее время.'}</p>
          )}
          {!manual && availability.isFetching && <p className="muted" role="status">Проверяем свободное время…</p>}
          {!manual && availability.isError && (
            <div className="stack-sm">
              <ErrorBanner error={availability.error} fallbackTitle="Не удалось проверить время" />
              <button type="button" className="btn btn-secondary" onClick={() => void availability.refetch()}>Проверить время снова</button>
            </div>
          )}
          {!manual && availability.isSuccess && startsFuture && !retrySameWrite && (
            <div className="stack-sm">
              <p className="muted" role="status">
                {slotAvailable ? 'Время свободно' : futureSlots.length ? 'Выбранное время недоступно. Выберите свободное:' : 'В этот день нет свободного времени.'}
              </p>
              {!slotAvailable && shownSlots.length > 0 && (
                <div className="row gap wrap calendar-booking-slots">
                  {shownSlots.map((slot) => (
                    <button type="button" className="btn btn-secondary" key={slot.starts_at}
                      onClick={() => { setStart(isoToDatetimeLocal(slot.starts_at, timezone)); submit.reset() }}>
                      {formatLocalInTimezone(slot.starts_at, timezone, { hour: '2-digit', minute: '2-digit' })}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="field">
            <label htmlFor="calendar-booking-note">Комментарий</label>
            <input id="calendar-booking-note" data-testid={manual ? 'manual-note' : undefined} value={note}
              disabled={submit.isPending} onChange={(event) => setNote(event.target.value)} />
          </div>
          {submit.error && <ErrorBanner error={submit.error} fallbackTitle="Не удалось создать запись" />}
          <button type="submit" className="btn btn-primary" data-testid={manual ? 'manual-submit' : undefined} disabled={submit.isPending || !canSubmit}>
            {submit.isPending ? 'Сохраняем…' : 'Сохранить запись'}
          </button>
        </form>
      )}
    </Modal>
  )
}
