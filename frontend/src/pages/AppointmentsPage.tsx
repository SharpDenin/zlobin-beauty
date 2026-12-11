import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useMemo, useState } from 'react'
import { apiRequest } from '@/shared/api/client'
import { userError } from '@/shared/lib/app-error'
import { hasMasterAccess, useAuth } from '@/features/auth/AuthProvider'
import { deviceTimeZone } from '@/shared/lib/service-timezone'
import { datetimeLocalToIso, isoToDatetimeLocal } from '@/shared/lib/time'
import { AppointmentCard } from '@/shared/ui/AppointmentCard'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Modal } from '@/shared/ui/Modal'
import { PageHeader } from '@/app/layout'
import { toast } from '@/shared/ui/Toast'
import { groupAppointmentsByVisit, visitGroupPrice, visitGroupTitle } from '@/pages/visit-plan-helpers'

type Appointment = {
  id: string
  service_name: string
  status: string
  starts_at: string
  ends_at: string
  price_minor: number
  master_user_id: string
  client_user_id: string
  client_display_name?: string
  master_display_name?: string
  visit_group_id?: string | null
  location_timezone?: string
  location_city?: string
  requires_client_card_view?: boolean
  client_card_viewed?: boolean
  allergy_test_recommended?: boolean
  first_visit_with_master?: boolean
  booked_for_note?: string
}

type ClientRow = { id: string; user_id: string; display_name: string }
type MasterService = { id: string; name: string; duration_minutes: number }

export function AppointmentsPage() {
  const { accessToken, user } = useAuth()
  const canMaster = hasMasterAccess(user)
  const [role, setRole] = useState<'client' | 'master'>(canMaster ? 'master' : 'client')
  const [archive, setArchive] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [rejectId, setRejectId] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('Не могу принять запись')
  const [manualOpen, setManualOpen] = useState(false)
  const [manualClientId, setManualClientId] = useState('')
  const [manualServiceId, setManualServiceId] = useState('')
  const [manualStarts, setManualStarts] = useState(() =>
    isoToDatetimeLocal(new Date(Date.now() - 60 * 60 * 1000).toISOString(), deviceTimeZone()),
  )
  const [manualNote, setManualNote] = useState('')
  const qc = useQueryClient()

  const query = useQuery({
    queryKey: ['appointments', role, archive],
    queryFn: () => {
      const params = new URLSearchParams({ role })
      if (archive) params.set('hidden', '1')
      return apiRequest<{ items: Appointment[] }>(`/v1/appointments/mine?${params}`, { token: accessToken })
    },
    enabled: Boolean(accessToken),
  })

  const clients = useQuery({
    queryKey: ['clients-mine-manual'],
    queryFn: () => apiRequest<{ items: ClientRow[] }>('/v1/clients/mine', { token: accessToken }),
    enabled: Boolean(accessToken && canMaster && manualOpen),
  })

  const meMaster = useQuery({
    queryKey: ['me-master-manual'],
    queryFn: () =>
      apiRequest<{ master: { id: string }; services: MasterService[] }>('/v1/me/master', { token: accessToken }),
    enabled: Boolean(accessToken && canMaster && manualOpen),
  })

  const services = useMemo(() => meMaster.data?.services ?? [], [meMaster.data?.services])

  const unhide = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/v1/appointments/${id}/unhide`, { method: 'POST', token: accessToken }),
    onSuccess: async () => {
      toast.success('Запись возвращена из архива')
      await qc.invalidateQueries({ queryKey: ['appointments'] })
      await qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
    },
    onError: (e) => setActionError(userError(e, 'Не удалось вернуть запись')),
  })

  const confirm = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/v1/appointments/${id}/confirm`, { method: 'POST', token: accessToken }),
    onSuccess: async () => {
      setActionError(null)
      toast.success('Запись подтверждена')
      await qc.invalidateQueries({ queryKey: ['appointments'] })
    },
    onError: (e) => setActionError(userError(e, 'Не удалось подтвердить запись')),
  })

  const reject = useMutation({
    mutationFn: (input: { id: string; reason: string }) =>
      apiRequest(`/v1/appointments/${input.id}/reject`, {
        method: 'POST',
        token: accessToken,
        body: { reason: input.reason },
      }),
    onSuccess: async () => {
      setActionError(null)
      setRejectId(null)
      toast.success('Запись отклонена')
      await qc.invalidateQueries({ queryKey: ['appointments'] })
    },
    onError: (e) => setActionError(userError(e, 'Не удалось отклонить запись')),
  })

  const manualEntry = useMutation({
    mutationFn: () => {
      const masterId = meMaster.data?.master.id
      if (!masterId) throw new Error('Нет профиля мастера')
      return apiRequest('/v1/appointments', {
        token: accessToken,
        body: {
          master_id: masterId,
          service_id: manualServiceId,
          client_user_id: manualClientId,
          starts_at: datetimeLocalToIso(manualStarts),
          source: 'manual_entry',
          complete_now: true,
          booked_for_note: manualNote.trim() || undefined,
        },
      })
    },
    onSuccess: async () => {
      toast.success('Запись внесена')
      setManualOpen(false)
      setManualNote('')
      setActionError(null)
      await qc.invalidateQueries({ queryKey: ['appointments'] })
      await qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
    },
    onError: (e) => setActionError(userError(e, 'Не удалось внести запись')),
  })

  return (
    <main className="page stack">
      <PageHeader
        back={false}
        title={archive ? 'Архив записей' : 'Записи'}
        subtitle={archive ? 'Скрытые записи. Можно вернуть в обычный список.' : undefined}
        actions={
          <div className="stack-sm appointments-header-actions">
            {canMaster ? (
              <div className="segmented segmented--2" role="group" aria-label="Роль в записях">
                <label className={role === 'client' ? 'is-active' : ''}>
                  <input type="radio" name="appt-role" checked={role === 'client'} onChange={() => { setRole('client'); setArchive(false) }} />
                  Клиент
                </label>
                <label className={role === 'master' ? 'is-active' : ''}>
                  <input type="radio" name="appt-role" checked={role === 'master'} onChange={() => setRole('master')} />
                  Мастер
                </label>
              </div>
            ) : null}
            <div className="row gap wrap">
              {canMaster && role === 'master' && !archive && (
                <button
                  type="button"
                  className="btn btn-primary btn-compact"
                  data-testid="appointments-manual-entry"
                  onClick={() => { setManualOpen(true); setActionError(null) }}
                >
                  Внести запись
                </button>
              )}
              <button
                type="button"
                className={`btn btn-compact ${archive ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="appointments-archive-toggle"
                onClick={() => setArchive((v) => !v)}
              >
                {archive ? 'К активным' : 'Архив'}
              </button>
            </div>
          </div>
        }
      />

      {actionError && <ErrorBanner error={actionError} />}
      {query.isLoading && (
        <div className="list">
          <div className="skeleton skeleton-card" />
          <div className="skeleton skeleton-card" />
          <div className="skeleton skeleton-card" />
        </div>
      )}
      {query.isError && (
        <div className="stack">
          <ErrorBanner error={query.error} fallbackTitle="Не удалось загрузить записи" />
          <button className="btn btn-secondary" type="button" onClick={() => void query.refetch()}>Повторить</button>
        </div>
      )}
      {query.data && query.data.items.length === 0 && (
        <EmptyState
          title={archive ? 'Архив пуст' : 'Записей пока нет'}
          text={
            archive
              ? 'Скрытые записи появятся здесь.'
              : role === 'client'
                ? 'Выберите мастера и удобное время.'
                : 'Внесите запись вручную или создайте в календаре.'
          }
          action={
            archive
              ? <button className="btn btn-secondary" type="button" onClick={() => setArchive(false)}>К активным</button>
              : role === 'client'
                ? <Link className="btn btn-primary" to="/search">Найти мастера</Link>
                : (
                  <div className="row gap wrap">
                    <button className="btn btn-primary" type="button" onClick={() => setManualOpen(true)}>Внести запись</button>
                    <Link className="btn btn-secondary" to="/calendar">Календарь</Link>
                  </div>
                )
          }
        />
      )}

      <div className="list">
        {(role === 'client'
          ? groupAppointmentsByVisit(query.data?.items ?? [])
          : (query.data?.items ?? []).map((a) => ({ key: a.id, combined: false, items: [a] }))
        ).map((group) => {
          const a = group.items[0]
          return (
          <AppointmentCard
            key={group.key}
            to={`/appointments/${a.id}${archive ? '?from=archive' : ''}`}
            serviceName={visitGroupTitle(group)}
            personName={role === 'master' ? a.client_display_name : a.master_display_name}
            subtitle={
              group.combined
                ? 'Визит из двух услуг'
                : a.booked_for_note
                  ? `Для: ${a.booked_for_note}`
                  : undefined
            }
            status={a.status}
            startsAt={a.starts_at}
            locationTimezone={a.location_timezone}
            locationCity={a.location_city}
            priceMinor={visitGroupPrice(group)}
            actions={
              archive ? (
                <button
                  className="btn btn-secondary btn-compact"
                  type="button"
                  data-testid={`appointment-unhide-${a.id}`}
                  disabled={unhide.isPending}
                  onClick={(e) => {
                    e.preventDefault()
                    unhide.mutate(a.id)
                  }}
                >
                  Вернуть
                </button>
              ) : role === 'master' && a.status === 'pending_confirmation' ? (
              <>
                {a.requires_client_card_view ? (
                  <Link
                    className="btn btn-secondary btn-compact"
                    to={`/appointments/${a.id}`}
                    data-testid={`appointment-review-card-${a.id}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    Карточка клиента
                  </Link>
                ) : (
                  <button
                    className="btn btn-primary btn-compact"
                    type="button"
                    data-testid={`appointment-confirm-${a.id}`}
                    disabled={confirm.isPending || reject.isPending}
                    onClick={(e) => {
                      e.preventDefault()
                      confirm.mutate(a.id)
                    }}
                  >
                    Подтвердить
                  </button>
                )}
                <button
                  className="btn btn-secondary btn-compact"
                  type="button"
                  disabled={confirm.isPending || reject.isPending}
                  onClick={(e) => {
                    e.preventDefault()
                    setRejectReason('Не могу принять запись')
                    setRejectId(a.id)
                  }}
                >
                  Отклонить
                </button>
              </>
            ) : undefined}
          />
          )
        })}
      </div>

      <Modal
        open={Boolean(rejectId)}
        onClose={() => setRejectId(null)}
        title="Отклонить запись"
        footer={
          <button
            className="btn btn-primary btn-block"
            type="button"
            disabled={reject.isPending || !rejectId}
            onClick={() => rejectId && reject.mutate({ id: rejectId, reason: rejectReason.trim() || 'Отклонено мастером' })}
          >
            {reject.isPending ? 'Отправляем…' : 'Отклонить'}
          </button>
        }
      >
        <div className="field">
          <label htmlFor="reject-reason">Причина</label>
          <textarea id="reject-reason" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
        </div>
      </Modal>

      <Modal
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        title="Внести запись"
        size="md"
        label="Ручное внесение записи"
      >
        <div className="stack" data-testid="manual-appointment-form">
          <p className="muted">Для визита вне приложения — укажите клиента, услугу и время. Запись сохранится как выполненная.</p>
          {(clients.isLoading || meMaster.isLoading) && <div className="state-box">Загрузка…</div>}
          <div className="field">
            <label htmlFor="manual-client">Клиент</label>
            <select
              id="manual-client"
              data-testid="manual-client"
              value={manualClientId}
              onChange={(e) => setManualClientId(e.target.value)}
            >
              <option value="">Выберите клиента</option>
              {(clients.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.user_id}>{c.display_name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="manual-service">Услуга</label>
            <select
              id="manual-service"
              data-testid="manual-service"
              value={manualServiceId}
              onChange={(e) => setManualServiceId(e.target.value)}
            >
              <option value="">Выберите услугу</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="manual-starts">Дата и время</label>
            <input
              id="manual-starts"
              data-testid="manual-starts"
              type="datetime-local"
              value={manualStarts}
              onChange={(e) => setManualStarts(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="manual-note">Комментарий</label>
            <input
              id="manual-note"
              data-testid="manual-note"
              value={manualNote}
              onChange={(e) => setManualNote(e.target.value)}
              placeholder="Необязательно"
            />
          </div>
          <button
            className="btn btn-primary"
            type="button"
            data-testid="manual-submit"
            disabled={manualEntry.isPending || !manualClientId || !manualServiceId || !manualStarts || !meMaster.data?.master.id}
            onClick={() => manualEntry.mutate()}
          >
            {manualEntry.isPending ? 'Сохраняем…' : 'Сохранить запись'}
          </button>
        </div>
      </Modal>
    </main>
  )
}
