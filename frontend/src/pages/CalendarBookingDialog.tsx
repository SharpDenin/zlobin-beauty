import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { appointmentStatusLabel } from '@/shared/lib/status'
import { datetimeLocalToIso, formatLocalInTimezone } from '@/shared/lib/time'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Modal } from '@/shared/ui/Modal'

type Props = {
  token: string | null
  slot: Date
  timezone: string
  clients: Array<{ user_id: string; display_name: string }>
  onClose: () => void
}

function startInScheduleTimezone(value: string, timezone: string) {
  try {
    return datetimeLocalToIso(value, timezone)
  } catch {
    return null
  }
}

export function CalendarBookingDialog({ token, slot, timezone, clients, onClose }: Props) {
  const qc = useQueryClient()
  const [serviceId, setServiceId] = useState('')
  const [clientId, setClientId] = useState('')
  const [note, setNote] = useState('')
  const localStart = new Date(slot.getTime() - slot.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  const [start, setStart] = useState(localStart)
  const retry = useRef<{ payload: string; key: string } | null>(null)
  const me = useQuery({
    queryKey: ['calendar-booking-master'],
    queryFn: () => apiRequest<{ master: { id: string; display_name: string }; services: Array<{ id: string; name: string; duration_minutes?: number; booking_mode?: string; published?: boolean; archived_at?: string }> }>('/v1/me/master', { token }),
    enabled: Boolean(token),
  })
  const services = (me.data?.services ?? []).filter((service) => service.booking_mode !== 'fixed_window' && service.published !== false && !service.archived_at)
  const duration = services.find((service) => service.id === serviceId)?.duration_minutes
  const startsAt = startInScheduleTimezone(start, timezone)
  const estimatedEnd = duration && startsAt
    ? formatLocalInTimezone(new Date(Date.parse(startsAt) + duration * 60_000).toISOString(), timezone, { dateStyle: 'medium', timeStyle: 'short' })
    : null
  const submit = useMutation({
    mutationFn: () => {
      if (!me.data?.master.id) throw new Error('Профиль мастера не найден')
      if (!startsAt) throw new Error('Укажите допустимое время по местному времени расписания')
      const body = {
        master_id: me.data.master.id,
        client_user_id: clientId,
        service_id: serviceId,
        starts_at: startsAt,
        booked_for_note: note.trim() || undefined,
      }
      const payload = JSON.stringify(body)
      if (retry.current?.payload !== payload) retry.current = { payload, key: crypto.randomUUID() }
      return apiRequest<{ id: string; status: string }>('/v1/appointments', { token, body, idempotencyKey: retry.current.key })
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
      void qc.invalidateQueries({ queryKey: ['appointments'] })
    },
  })

  return (
    <Modal open onClose={() => { if (!submit.isPending) onClose() }} title={submit.data ? 'Запись создана' : 'Новая запись'}>
      {submit.data ? (
        <div className="stack">
          <p role="status">{appointmentStatusLabel(submit.data.status)}</p>
          <Link className="btn btn-primary" to={`/appointments/${submit.data.id}`}>Открыть запись</Link>
        </div>
      ) : (
        <form className="stack" onSubmit={(event) => {
          event.preventDefault()
          if (!submit.isPending && serviceId && clientId && startsAt) submit.mutate()
        }}>
          <p className="muted">Мастер: {me.data?.master.display_name || 'Ваш профиль'}</p>
          {me.isError && <ErrorBanner error={me.error} fallbackTitle="Не удалось загрузить услуги" />}
          <div className="field">
            <label htmlFor="calendar-booking-client">Клиент *</label>
            <select id="calendar-booking-client" value={clientId} onChange={(event) => setClientId(event.target.value)} required>
              <option value="">Выберите клиента</option>
              {clients.map((client) => <option key={client.user_id} value={client.user_id}>{client.display_name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="calendar-booking-service">Услуга *</label>
            <select id="calendar-booking-service" value={serviceId} onChange={(event) => setServiceId(event.target.value)} required>
              <option value="">Выберите услугу</option>
              {services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="calendar-booking-start">Дата и время *</label>
            <input id="calendar-booking-start" type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} required />
            <small className="muted">По местному времени расписания</small>
          </div>
          {estimatedEnd && <p className="muted">Окончание: {estimatedEnd} · {duration} мин</p>}
          <div className="field">
            <label htmlFor="calendar-booking-note">Комментарий</label>
            <input id="calendar-booking-note" value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
          {submit.error && <ErrorBanner error={submit.error} fallbackTitle="Не удалось создать запись" />}
          <button type="submit" className="btn btn-primary" disabled={submit.isPending || !clientId || !serviceId || !startsAt}>
            {submit.isPending ? 'Сохраняем…' : 'Сохранить запись'}
          </button>
        </form>
      )}
    </Modal>
  )
}
