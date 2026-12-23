import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { AppointmentCard } from '@/shared/ui/AppointmentCard'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { PageHeader } from '@/app/layout'
import { toast } from '@/shared/ui/Toast'
import { isTerminalStatus } from '@/pages/calendar-helpers'
import { groupAppointmentsByVisit, visitGroupPrice, visitGroupTitle, type ListedAppointment } from '@/pages/visit-plan-helpers'

type ClientAppointment = ListedAppointment & { location_name?: string }

export function AppointmentsPage() {
  const { accessToken, user } = useAuth()
  const [params, setParams] = useSearchParams()
  const archive = params.get('panel') === 'archive'
  const history = params.get('tab') === 'history'
  const qc = useQueryClient()

  const query = useQuery({
    queryKey: ['appointments', 'client', user?.id, archive],
    queryFn: () => apiRequest<{ items: ClientAppointment[] }>(
      `/v1/appointments/mine?role=client${archive ? '&hidden=1' : ''}`, { token: accessToken },
    ),
    enabled: Boolean(accessToken),
  })

  const unhide = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/v1/appointments/${id}/unhide`, { method: 'POST', token: accessToken }),
    onSuccess: async (_, id) => {
      toast.success('Запись возвращена из архива')
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['appointments'] }),
        qc.invalidateQueries({ queryKey: ['calendar-appointments'] }),
        qc.invalidateQueries({ queryKey: ['owner-start-appointments'] }),
        qc.invalidateQueries({ queryKey: ['appointment', id] }),
      ])
    },
  })

  const now = Date.now()
  const items = (query.data?.items ?? []).filter((item) => {
    if (item.client_user_id && item.client_user_id !== user?.id) return false
    const past = isTerminalStatus(item.status)
      || (item.status !== 'in_progress' && Date.parse(item.ends_at || item.starts_at) < now)
    return archive || past === history
  }).sort((a, b) => archive || history
    ? Date.parse(b.starts_at) - Date.parse(a.starts_at)
    : Date.parse(a.starts_at) - Date.parse(b.starts_at))
  const locationById = new Map(items.map((item) => [item.id, item.location_name]))

  return (
    <main className="page stack">
      <PageHeader
        back={false}
        title={archive ? 'Архив записей' : 'Мои записи'}
        subtitle={archive ? 'Скрытые записи. Можно вернуть в обычный список.' : undefined}
        actions={
          <button type="button" className="btn btn-secondary" data-testid="appointments-archive-toggle"
            onClick={() => {
              const next = new URLSearchParams(params)
              if (archive) next.delete('panel')
              else next.set('panel', 'archive')
              setParams(next)
            }}>
            {archive ? 'К моим записям' : 'Архив'}
          </button>
        }
      />

      {!archive && (
        <div className="segmented segmented--2" role="group" aria-label="Период записей">
          <label className={!history ? 'is-active' : ''}>
            <input type="radio" name="appointments-period" checked={!history} onChange={() => setParams({})} />
            Предстоящие
          </label>
          <label className={history ? 'is-active' : ''}>
            <input type="radio" name="appointments-period" checked={history} onChange={() => setParams({ tab: 'history' })} />
            История
          </label>
        </div>
      )}
      {unhide.error && <ErrorBanner error={unhide.error} fallbackTitle="Не удалось вернуть запись" />}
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
      {query.isSuccess && items.length === 0 && (
        <EmptyState
          title={archive ? 'Архив пуст' : history ? 'История пока пуста' : 'Нет предстоящих записей'}
          text={archive ? 'Скрытые записи появятся здесь.' : history ? 'Здесь будут завершённые и отменённые визиты.' : 'Выберите мастера и удобное время.'}
          action={!archive && !history ? <Link className="btn btn-primary" to="/search">Найти мастера</Link> : undefined}
        />
      )}

      {items.length > 0 && (
        <div className="list">
          {groupAppointmentsByVisit(items).map((group) => {
            const a = group.items[0]
            return (
              <AppointmentCard
                key={group.key}
                to={`/appointments/${a.id}${archive ? '?from=archive' : history ? '?from=history' : ''}`}
                serviceName={visitGroupTitle(group)}
                personName={a.master_display_name}
                subtitle={[
                  locationById.get(a.id),
                  group.combined ? 'Визит из двух услуг' : a.booked_for_note ? `Для: ${a.booked_for_note}` : undefined,
                ].filter(Boolean).join(' · ')}
                status={a.status}
                startsAt={a.starts_at}
                locationTimezone={a.location_timezone}
                locationCity={a.location_city}
                priceMinor={visitGroupPrice(group)}
                actions={archive ? (
                  <button type="button" className="btn btn-secondary btn-compact" data-testid={`appointment-unhide-${a.id}`}
                    disabled={unhide.isPending} onClick={() => unhide.mutate(a.id)}>
                    Вернуть
                  </button>
                ) : undefined}
              />
            )
          })}
        </div>
      )}
    </main>
  )
}
