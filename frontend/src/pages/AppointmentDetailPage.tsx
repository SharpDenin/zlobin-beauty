import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@hookform/resolvers/zod'
import { apiRequest } from '@/shared/api/client'
import { userError } from '@/shared/lib/app-error'
import { useAuth } from '@/features/auth/AuthProvider'
import { useMessenger } from '@/features/messenger/MessengerProvider'
import { formatMoney } from '@/shared/lib/money'
import { shortPersonName } from '@/features/owner-home/owner-home-helpers'
import { appointmentStatusLabel, statusBadgeClass } from '@/shared/lib/status'
import { MediaDropzone } from '@/shared/ui/MediaDropzone'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { EmptyState } from '@/shared/ui/EmptyState'
import { MediaImage } from '@/shared/ui/MediaImage'
import { Modal } from '@/shared/ui/Modal'
import { useToast } from '@/shared/ui/Toast'
import { useMobileLayout } from '@/shared/ui/useMobileLayout'
import { ServiceSchemeForm, buildCategoryFields } from '@/features/scheme/ServiceSchemeForm'
import { VisitSchemeSummary } from '@/features/scheme/VisitSchemeSummary'
import { hasColorFormulaInput } from '@/shared/lib/visit-visibility'
import { AppointmentMaterialsForm } from '@/pages/MasterInventoryPage'
import { CalendarAvailability } from '@/pages/CalendarAvailability'
import { RescheduleDialog } from '@/pages/RescheduleDialog'
import { canRescheduleAppointment } from '@/pages/reschedule-helpers'
import { formatDualTime, formatLocalInTimezone } from '@/shared/lib/time'
import { resolveServiceTimezone } from '@/shared/lib/service-timezone'

type Appointment = {
  id: string
  service_id: string
  service_name: string
  status: string
  starts_at: string
  ends_at: string
  price_minor: number
  duration_minutes: number
  master_user_id: string
  client_user_id: string
  client_display_name?: string
  master_display_name?: string
  organization_id: string
  cancel_reason?: string
  location_timezone?: string
  location_name?: string
  location_city?: string
  booking_mode?: string
  visit_group_id?: string | null
  hidden_for_me?: boolean
  client_card_viewed?: boolean
  requires_client_card_view?: boolean
  allergy_test_recommended?: boolean
  first_visit_with_master?: boolean
}

const cancelSchema = z.object({ reason: z.string().min(2, 'Укажите причину') })
const reviewSchema = z.object({
  master_rating: z.coerce.number().min(1).max(5),
  result_rating: z.coerce.number().min(1).max(5),
  comment: z.string().optional(),
  publish_allowed: z.boolean().optional(),
})

export function AppointmentDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const fromArchive = searchParams.get('from') === 'archive'
  const { accessToken, user } = useAuth()
  const compact = useMobileLayout()
  const messenger = useMessenger()
  const qc = useQueryClient()
  const toast = useToast()
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [cardBusy, setCardBusy] = useState(false)
  const [hiddenView, setHiddenView] = useState(fromArchive)
  const [beforeDraft, setBeforeDraft] = useState<string | null>(null)
  const [afterDraft, setAfterDraft] = useState<string | null>(null)
  const [technique, setTechnique] = useState('')
  const [schemeFields, setSchemeFields] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState('')
  const [productName, setProductName] = useState('')
  const [productQty, setProductQty] = useState('')
  const [proportion, setProportion] = useState('')
  const [skipScheme, setSkipScheme] = useState(false)
  const [skipConfirmed, setSkipConfirmed] = useState(false)
  const [omitFormula, setOmitFormula] = useState(false)
  const [rescheduleOpen, setRescheduleOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)

  const query = useQuery({
    queryKey: ['appointment', id],
    queryFn: () => apiRequest<Appointment>(`/v1/appointments/${id}`, { token: accessToken }),
    enabled: Boolean(id && accessToken),
  })

  const history = useQuery({
    queryKey: ['appointment-history', id],
    queryFn: () => apiRequest<{ items: Array<{ from_status: string | null; to_status: string; reason: string; created_at: string }> }>(`/v1/appointments/${id}/history`, { token: accessToken }),
    enabled: Boolean(id && accessToken),
    retry: false,
  })

  const photos = useQuery({
    queryKey: ['appointment-photos', id],
    queryFn: () =>
      apiRequest<{ items: Array<{ id: string; media_id: string; kind: string }> }>(
        `/v1/appointments/${id}/photos`,
        { token: accessToken },
      ),
    enabled: Boolean(id && accessToken),
  })

  const visitGroup = useQuery({
    queryKey: ['appointment-group', id],
    queryFn: () => apiRequest<{ items: Appointment[] }>(`/v1/appointments/${id}/group`, { token: accessToken }),
    enabled: Boolean(id && accessToken && query.data?.visit_group_id),
    retry: false,
  })

  const subscription = useQuery({
    queryKey: ['me-subscription'],
    queryFn: () =>
      apiRequest<{ effective_plan: string; features?: string[] }>('/v1/me/subscription', { token: accessToken }),
    enabled: Boolean(accessToken),
  })
  const canSkipScheme = Boolean(subscription.data?.features?.includes('skip_service_scheme'))
  const isPremium = subscription.data?.effective_plan === 'premium'
  const [photoPending, setPhotoPending] = useState(false)

  const deletePhoto = useMutation({
    mutationFn: (photoId: string) =>
      apiRequest(`/v1/appointments/${id}/photos/${photoId}`, { method: 'DELETE', token: accessToken }),
    onSuccess: async () => {
      setOk('Фото удалено')
      await qc.invalidateQueries({ queryKey: ['appointment-photos', id] })
    },
    onError: (e) => setError(userError(e, 'Не удалось удалить')),
  })

  const cancelForm = useForm<z.infer<typeof cancelSchema>>({ resolver: zodResolver(cancelSchema) })
  const reviewForm = useForm<z.infer<typeof reviewSchema>>({
    resolver: zodResolver(reviewSchema),
    defaultValues: { master_rating: 5, result_rating: 5, publish_allowed: true },
  })

  const act = useMutation({
    mutationFn: async (input: { path: string; body?: unknown }) =>
      apiRequest(input.path, { method: 'POST', token: accessToken, body: input.body }),
    onSuccess: async (_, vars) => {
      setError(null)
      const cancelled = vars.path.endsWith('/cancel')
      setOk(cancelled && compact ? 'Запись отменена' : 'Изменения сохранены')
      await qc.invalidateQueries({ queryKey: ['appointment', id] })
      await qc.invalidateQueries({ queryKey: ['appointments'] })
      await qc.invalidateQueries({ queryKey: ['appointment-history', id] })
      if (cancelled) {
        setCancelOpen(false)
        await qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
        await qc.invalidateQueries({ queryKey: ['slots'] })
      }
      if (vars.path.includes('complete')) {
        await qc.invalidateQueries({ queryKey: ['clients'] })
      }
    },
    onError: (e) => {
      setOk(null)
      setError(userError(e, 'Операция не выполнена'))
    },
  })

  const hideMut = useMutation({
    mutationFn: (mode: 'hide' | 'unhide') =>
      apiRequest(`/v1/appointments/${id}/${mode}`, { method: 'POST', token: accessToken }),
    onSuccess: async (_data, mode) => {
      setHiddenView(mode === 'hide')
      setOk(mode === 'hide' ? 'Запись скрыта в архив' : 'Запись возвращена из архива')
      toast.success(mode === 'hide' ? 'Запись скрыта' : 'Запись возвращена')
      await qc.invalidateQueries({ queryKey: ['appointment', id] })
      await qc.invalidateQueries({ queryKey: ['appointments'] })
      await qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
    },
    onError: (e) => {
      setError(userError(e, 'Не удалось изменить видимость записи'))
      toast.error(userError(e, 'Не удалось изменить видимость записи'))
    },
  })

  if (query.isLoading) return <div className="page state-box">Загрузка записи…</div>
  if (query.isError) {
    return (
      <main className="page">
        <ErrorBanner error={query.error} fallbackTitle="Не удалось открыть запись" />
      </main>
    )
  }
  if (!query.data) {
    return (
      <main className="page">
        <EmptyState title="Запись недоступна" text="Запись не найдена или у вас нет к ней доступа." />
      </main>
    )
  }

  const a = query.data
  const isHidden = hiddenView || Boolean(a.hidden_for_me)
  const isMaster = user?.id === a.master_user_id
  const isClient = user?.id === a.client_user_id
  const cancellable = ['pending_confirmation', 'confirmed'].includes(a.status)
  const canReschedule = canRescheduleAppointment(a.status, a.booking_mode)
  const canStart = isMaster && a.status === 'confirmed'
  const canComplete = isMaster && a.status === 'in_progress'
  const canNoShow = isMaster && a.status === 'confirmed'
  const canReview = isClient && a.status === 'completed'
  const canUploadPhotos = isMaster && ['confirmed', 'in_progress', 'completed'].includes(a.status)
  const canConfirm = isMaster && a.status === 'pending_confirmation'
  const needsCardView = Boolean(a.requires_client_card_view)
  const hasFormula = hasColorFormulaInput(schemeFields, productName)
  const canOmitFormula = isPremium && hasFormula

  async function openClientCard() {
    if (!accessToken || !id) return
    setCardBusy(true)
    setError(null)
    try {
      const res = await apiRequest<{ client_card_id: string }>(`/v1/appointments/${id}/view-client-card`, {
        method: 'POST',
        token: accessToken,
        body: {},
      })
      await qc.invalidateQueries({ queryKey: ['appointment', id] })
      navigate(`/clients/${res.client_card_id}?fromAppointment=${id}&returnTo=${encodeURIComponent(`/appointments/${id}`)}`)
    } catch (e) {
      setError(userError(e, 'Не удалось открыть карточку клиента'))
    } finally {
      setCardBusy(false)
    }
  }

  async function attachVisitPhoto(mediaId: string | null, kind: 'before' | 'after') {
    if (!mediaId) {
      if (kind === 'before') setBeforeDraft(null)
      else setAfterDraft(null)
      return
    }
    if (!accessToken || !id) return
    setPhotoPending(true)
    setError(null)
    try {
      await apiRequest(`/v1/appointments/${id}/photos`, {
        token: accessToken,
        body: { media_id: mediaId, kind },
      })
      const msg = kind === 'before' ? 'Фото «до» добавлено' : 'Фото «после» добавлено'
      setOk(msg)
      toast.success(msg)
      if (kind === 'before') setBeforeDraft(null)
      else setAfterDraft(null)
      await qc.invalidateQueries({ queryKey: ['appointment-photos', id] })
    } catch (e) {
      const msg = userError(e, 'Не удалось загрузить фото')
      setError(msg)
      toast.error(msg)
      if (kind === 'before') setBeforeDraft(null)
      else setAfterDraft(null)
    } finally {
      setPhotoPending(false)
    }
  }

  return (
    <main className="page stack">
      <div className="row between">
        <h1>Запись</h1>
        <div className="row">
          {(isClient || isMaster) && (
            <button
              className="btn btn-secondary btn-compact"
              type="button"
              data-testid="write-appointment"
              onClick={async () => {
                try {
                  if (isClient) {
                    await messenger.start({ type: 'client_master', master_user_id: a.master_user_id })
                  } else {
                    await messenger.start({ type: 'client_master', client_user_id: a.client_user_id })
                  }
                } catch (e) {
                  setError(userError(e, 'Не удалось открыть переписку'))
                }
              }}
            >
              Написать
            </button>
          )}
          <span className={`badge ${statusBadgeClass(a.status)}`}>{appointmentStatusLabel(a.status)}</span>
        </div>
      </div>

      <section className="card stack-sm appt-summary" data-testid="appointment-summary">
        <div className="appt-summary-who">
          <span className="appt-card-avatar" aria-hidden="true">
            {(shortPersonName(isMaster ? a.client_display_name : a.master_display_name) || (isMaster ? 'К' : 'М')).trim().slice(0, 1).toUpperCase()}
          </span>
          <div className="stack-sm" style={{ minWidth: 0 }}>
            <strong>
              {shortPersonName(isMaster ? a.client_display_name : a.master_display_name)
                || (isMaster ? 'Клиент' : 'Мастер')}
            </strong>
            <p>{a.service_name}</p>
            <p>
              {(() => {
                const tz = resolveServiceTimezone(a.location_timezone, a.location_city)
                const start = formatLocalInTimezone(a.starts_at, tz, { hour: '2-digit', minute: '2-digit' })
                const end = formatLocalInTimezone(a.ends_at, tz, { hour: '2-digit', minute: '2-digit' })
                const day = formatLocalInTimezone(a.starts_at, tz, { day: 'numeric', month: 'short' })
                return `${start}–${end} · ${day}`
              })()}
            </p>
            {a.location_timezone || a.location_city ? (
              <p className="muted caption">{formatDualTime(a.starts_at, resolveServiceTimezone(a.location_timezone, a.location_city))}</p>
            ) : null}
          </div>
        </div>
        <p><span className={`badge ${statusBadgeClass(a.status)}`}>{appointmentStatusLabel(a.status)}</span></p>
        {a.cancel_reason && <p>Причина отмены: {a.cancel_reason}</p>}
      </section>

      {(visitGroup.data?.items.length ?? 0) > 1 && (
        <section className="card stack-sm">
          <h2>Визит</h2>
          <p className="muted">Связанные процедуры одной записи</p>
          <div className="list">
            {visitGroup.data!.items.map((leg) => (
              <Link key={leg.id} className="list-item" to={`/appointments/${leg.id}`}>
                <strong>{leg.service_name}</strong>
                <p className="muted">
                  {formatLocalInTimezone(
                    leg.starts_at,
                    resolveServiceTimezone(
                      (leg as { location_timezone?: string }).location_timezone ?? a.location_timezone,
                      (leg as { location_city?: string }).location_city ?? a.location_city,
                    ),
                    { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
                  )}
                  {' · '}
                  {formatMoney(leg.price_minor)}
                </p>
              </Link>
            ))}
          </div>
        </section>
      )}

      {error && !(compact && cancelOpen) && <ErrorBanner error={error} />}
      {ok && <div className="state-box success">{ok}</div>}

      {isMaster && a.allergy_test_recommended && (
        <section className="card stack-sm" data-testid="allergy-test-warning" role="status">
          <h2>Аллерго-проба</h2>
          <p>
            {a.first_visit_with_master
              ? 'Первая запись клиента к вам: проведите аллерго-пробу по утверждённому протоколу салона/бренда перед окрашиванием.'
              : 'Рекомендуется провести аллерго-пробу по утверждённому протоколу салона/бренда при необходимости.'}
          </p>
          <p className="muted">
            Отсутствие отмеченных аллергий в паспорте клиента не означает, что проба уже проведена.
          </p>
        </section>
      )}

      {canConfirm && (
        <section className="card stack-sm" data-testid="appointment-confirm-block">
          <h2>Подтверждение</h2>
          {needsCardView ? (
            <>
              <p data-testid="confirm-blocked-hint">
                Сначала просмотрите карточку клиента. Подтверждение станет доступно после просмотра.
              </p>
              <button
                className="btn btn-secondary btn-block"
                type="button"
                data-testid="open-client-card-before-confirm"
                disabled={cardBusy || act.isPending}
                onClick={() => void openClientCard()}
              >
                {cardBusy ? 'Открываем…' : 'Открыть карточку клиента'}
              </button>
              <button className="btn btn-primary btn-block" type="button" disabled data-testid="confirm-appointment-disabled">
                Подтвердить
              </button>
            </>
          ) : (
            <button
              className="btn btn-primary btn-block"
              type="button"
              data-testid="confirm-appointment"
              disabled={act.isPending}
              onClick={() => act.mutate({ path: `/v1/appointments/${a.id}/confirm` })}
            >
              Подтвердить запись
            </button>
          )}
        </section>
      )}

      <button
        className="btn btn-ghost"
        type="button"
        aria-expanded={moreOpen}
        onClick={() => setMoreOpen((v) => !v)}
      >
        {moreOpen ? 'Скрыть подробности' : 'Подробности'}
      </button>

      {moreOpen && isMaster && a.service_id && a.organization_id && (
        <section className="card stack">
          <h2>Наличие материалов</h2>
          <CalendarAvailability
            token={accessToken}
            organizationId={a.organization_id}
            serviceId={a.service_id}
            appointmentId={a.id}
          />
        </section>
      )}

      {moreOpen && a.status === 'completed' && isMaster && (
        <AppointmentMaterialsForm appointmentId={a.id} orgId={a.organization_id} />
      )}

      {moreOpen && a.status === 'completed' && (
        <section className="card stack">
          <h2>Схема услуги</h2>
          <VisitSchemeSummary appointmentId={a.id} accessToken={accessToken} />
        </section>
      )}

      <section className="card stack">
        <h2>Действия</h2>
        <div className="row">
          {canStart && (
            <button className="btn btn-primary" type="button" disabled={act.isPending} onClick={() => act.mutate({ path: `/v1/appointments/${a.id}/start` })}>
              Начать приём
            </button>
          )}
          {canComplete && (
            <div className="stack">
              <h3>Схема услуги</h3>
              <p className="muted">
                {canSkipScheme
                  ? 'Можно заполнить схему или не раскрывать её — потребуется подтверждение.'
                  : 'На Free схема обязательна: техника и хотя бы один продукт или материал.'}
              </p>
              <ServiceSchemeForm
                appointmentId={a.id}
                accessToken={accessToken}
                disabled={act.isPending}
                fieldValues={schemeFields}
                onFieldChange={(key, value) => setSchemeFields((prev) => ({ ...prev, [key]: value }))}
                technique={technique}
                onTechniqueChange={setTechnique}
                notes={notes}
                onNotesChange={setNotes}
                productName={productName}
                onProductNameChange={setProductName}
                productQty={productQty}
                onProductQtyChange={setProductQty}
                proportion={proportion}
                onProportionChange={setProportion}
              />
              {canSkipScheme && (
                <label className="field-check">
                  <input
                    type="checkbox"
                    data-testid="skip-scheme"
                    checked={skipScheme}
                    onChange={(e) => {
                      setSkipScheme(e.target.checked)
                      setSkipConfirmed(false)
                    }}
                  />
                  <span>Не раскрывать схему</span>
                </label>
              )}
              {skipScheme && canSkipScheme && (
                <div className="card stack-sm" data-testid="scheme-skip-confirm">
                  <p>Схема не будет раскрыта другим мастерам. Эта возможность доступна в Premium.</p>
                  <label className="field-check">
                    <input type="checkbox" checked={skipConfirmed} onChange={(e) => setSkipConfirmed(e.target.checked)} />
                    <span>Подтверждаю, что схема не раскрывается</span>
                  </label>
                </div>
              )}
              {canOmitFormula && (
                <label className="field-check">
                  <input
                    type="checkbox"
                    data-testid="omit-formula"
                    checked={omitFormula}
                    onChange={(e) => setOmitFormula(e.target.checked)}
                  />
                  <span>Не указывать формулу</span>
                </label>
              )}
              <p className="muted saloni-only-mobile">После сохранения визит будет отмечен завершённым.</p>
              <button
                className="btn btn-primary"
                type="button"
                data-testid="complete-appointment"
                disabled={act.isPending || (skipScheme && !skipConfirmed)}
                onClick={() =>
                  act.mutate({
                    path: `/v1/appointments/${a.id}/complete`,
                    body: {
                      skipped: skipScheme,
                      omit_formula: canOmitFormula && omitFormula,
                      technique,
                      notes,
                      category_fields: buildCategoryFields(undefined, schemeFields, technique),
                      components: productName ? [{ name: productName, qty: productQty, proportion, unit: 'г' }] : [],
                    },
                  })
                }
              >
                Завершить
              </button>
            </div>
          )}
          {canNoShow && (
            <button className="btn btn-danger" type="button" disabled={act.isPending} onClick={() => act.mutate({ path: `/v1/appointments/${a.id}/no-show`, body: { reason: 'no_show' } })}>
              Неявка
            </button>
          )}
          {isMaster && (
            <button
              className="btn btn-secondary"
              type="button"
              data-testid="open-client-card"
              disabled={cardBusy}
              onClick={() => void openClientCard()}
            >
              Карточка клиента
            </button>
          )}
        </div>

        {(isMaster || isClient) && (
          <div className="stack-sm">
            <p className="muted">
              {isHidden
                ? 'Запись в архиве: скрыта из обычного списка и календаря. Статус и история сохранены.'
                : 'Можно скрыть запись в архив — без отмены и без удаления данных.'}
            </p>
            <button
              type="button"
              className={`btn btn-block ${isHidden ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="appointment-hide-toggle"
              disabled={hideMut.isPending}
              onClick={() => hideMut.mutate(isHidden ? 'unhide' : 'hide')}
            >
              {isHidden ? 'Вернуть из архива' : 'Скрыть в архив'}
            </button>
            <Link className="btn btn-ghost btn-compact" to="/appointments">
              К списку записей
            </Link>
          </div>
        )}

        {cancellable && !compact && (
          <form className="stack saloni-cancel-appointment" onSubmit={cancelForm.handleSubmit((v) => act.mutate({ path: `/v1/appointments/${a.id}/cancel`, body: v }))}>
            <div className="field">
              <label htmlFor="reason">Отмена · причина</label>
              <input id="reason" aria-invalid={Boolean(cancelForm.formState.errors.reason)} {...cancelForm.register('reason')} />
              {cancelForm.formState.errors.reason && <span className="error">{cancelForm.formState.errors.reason.message}</span>}
            </div>
            <button className="btn btn-danger btn-block" type="submit" disabled={act.isPending}>Отменить запись</button>
          </form>
        )}

        {canReschedule && (
          <div className="stack">
            {(visitGroup.data?.items.length ?? 0) > 1 && (
              <p className="muted">Это часть визита из двух услуг. Переносится только эта процедура.</p>
            )}
            <button className="btn btn-secondary btn-block" type="button" onClick={() => setRescheduleOpen(true)}>
              Перенести
            </button>
          </div>
        )}
      </section>

      {compact && cancellable && (
        <section className="card stack saloni-cancel-appointment" aria-label="Отмена визита">
          <button type="button" className="btn btn-ghost" disabled={act.isPending} onClick={() => {
            setError(null)
            setCancelOpen(true)
          }}>Отменить запись</button>
          <Modal open={cancelOpen} title="Отмена записи" showClose={false}
            onClose={() => {
              if (!act.isPending) {
                setError(null)
                setCancelOpen(false)
              }
            }}>
            <form className="stack" onSubmit={cancelForm.handleSubmit((v) => act.mutate({ path: `/v1/appointments/${a.id}/cancel`, body: v }))}>
              <p><strong>{a.service_name}</strong> · {formatLocalInTimezone(a.starts_at, resolveServiceTimezone(a.location_timezone, a.location_city), { dateStyle: 'medium', timeStyle: 'short' })}</p>
              <p role="note">
                {a.booking_mode === 'fixed_window' ? 'Отменяется только ваша запись, а не сеанс. ' : 'Запись будет отменена, а время освободится. '}
                Отменённую запись нельзя восстановить.
              </p>
              <div className="field">
                <label htmlFor="mobile-cancel-reason">Причина отмены *</label>
                <input id="mobile-cancel-reason" aria-invalid={Boolean(cancelForm.formState.errors.reason)} disabled={act.isPending} {...cancelForm.register('reason')} />
                {cancelForm.formState.errors.reason && <span className="error">{cancelForm.formState.errors.reason.message}</span>}
              </div>
              {error && <ErrorBanner error={error} fallbackTitle="Не удалось отменить запись" />}
              <button type="submit" className="btn btn-danger btn-block" disabled={act.isPending}>{act.isPending ? 'Отменяем…' : 'Подтвердить отмену'}</button>
              <button type="button" className="btn btn-ghost btn-block" disabled={act.isPending} onClick={() => {
                setError(null)
                setCancelOpen(false)
              }}>Оставить запись</button>
            </form>
          </Modal>
        </section>
      )}

      <RescheduleDialog
        open={rescheduleOpen}
        onClose={() => setRescheduleOpen(false)}
        appointment={a}
        token={accessToken}
        canOpenCalendar={isMaster}
        onSuccess={() => setOk('Запись перенесена')}
      />

      {moreOpen && (
      <section className="card stack">
        <h2>Фото до / после</h2>
        <p className="muted">Видят мастер и клиент этой записи. Загрузка — только мастер.</p>
        {photos.isLoading && <div className="state-box">Загрузка фото…</div>}
        <div className="list">
          {photos.data?.items.map((p) => (
            <article key={p.id} className="list-item stack-sm">
              <strong>{p.kind === 'before' ? 'До' : 'После'}</strong>
              <MediaImage mediaId={p.media_id} token={accessToken} alt={p.kind} className="portfolio-thumb" />
              {isMaster && (
                <button
                  className="btn btn-secondary btn-compact"
                  type="button"
                  disabled={deletePhoto.isPending}
                  onClick={() => deletePhoto.mutate(p.id)}
                >
                  Удалить
                </button>
              )}
            </article>
          ))}
        </div>
        {photos.data && photos.data.items.length === 0 && (
          <div className="state-box">Фото визита пока нет</div>
        )}
        {canUploadPhotos && (
          <div className="stack">
            <div className="field">
              <label>Добавить «до»</label>
              <MediaDropzone
                purpose="before_after"
                value={beforeDraft}
                onChange={(mediaId) => {
                  setBeforeDraft(mediaId)
                  if (mediaId) void attachVisitPhoto(mediaId, 'before')
                }}
                label="Фото до процедуры"
                disabled={photoPending}
              />
            </div>
            <div className="field">
              <label>Добавить «после»</label>
              <MediaDropzone
                purpose="before_after"
                value={afterDraft}
                onChange={(mediaId) => {
                  setAfterDraft(mediaId)
                  if (mediaId) void attachVisitPhoto(mediaId, 'after')
                }}
                label="Фото после процедуры"
                disabled={photoPending}
              />
            </div>
          </div>
        )}
      </section>
      )}

      {moreOpen && canReview && (
        <section className="card stack">
          <h2>Оставить отзыв</h2>
          <form className="stack" onSubmit={reviewForm.handleSubmit((v) => act.mutate({
            path: '/v1/reviews',
            body: {
              appointment_id: a.id,
              master_rating: v.master_rating,
              result_rating: v.result_rating,
              comment: v.comment ?? '',
              publish_allowed: Boolean(v.publish_allowed),
            },
          }))}>
            <div className="field">
              <label htmlFor="master_rating">Оценка мастера</label>
              <input id="master_rating" type="number" min={1} max={5} {...reviewForm.register('master_rating')} />
            </div>
            <div className="field">
              <label htmlFor="result_rating">Оценка результата</label>
              <input id="result_rating" type="number" min={1} max={5} {...reviewForm.register('result_rating')} />
            </div>
            <div className="field">
              <label htmlFor="comment">Комментарий</label>
              <textarea id="comment" {...reviewForm.register('comment')} />
            </div>
            <label className="row">
              <input type="checkbox" {...reviewForm.register('publish_allowed')} />
              <span>Разрешить публикацию на странице мастера</span>
            </label>
            <button className="btn btn-primary btn-block" type="submit" disabled={act.isPending}>Отправить отзыв</button>
          </form>
        </section>
      )}

      {moreOpen && (
      <section className="card stack">
        <h2>История статусов</h2>
        {history.isLoading && <div className="state-box">Загрузка…</div>}
        {history.isError && <div className="state-box">История пока недоступна</div>}
        {history.data && history.data.items.length === 0 && <div className="state-box">Пока нет изменений</div>}
        <div className="list">
          {history.data?.items.map((h, i) => (
            <div key={`${h.created_at}-${i}`} className="list-item">
              <strong>{appointmentStatusLabel(h.to_status)}</strong>
              <p>{new Date(h.created_at).toLocaleString('ru-RU')}</p>
              {h.reason && <p>{h.reason}</p>}
            </div>
          ))}
        </div>
      </section>
      )}
    </main>
  )
}
