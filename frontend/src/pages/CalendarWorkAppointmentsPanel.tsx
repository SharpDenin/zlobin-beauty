import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { AppointmentCard } from '@/shared/ui/AppointmentCard'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Modal } from '@/shared/ui/Modal'
import { toast } from '@/shared/ui/Toast'

type WorkAppointment = {
  id: string
  service_name: string
  client_display_name?: string
  master_display_name?: string
  status: string
  starts_at: string
  branch_id?: string
  location_name?: string
  location_timezone?: string
  location_city?: string
  price_minor?: number
}

type Props = {
  panel: 'pending' | 'archive'
  userId: string
  token: string | null
  salon?: { organizationId: string; branchId: string }
  personalPending?: boolean
  onClose: () => void
}

export function CalendarWorkAppointmentsPanel({ panel, userId, token, salon, personalPending, onClose }: Props) {
  const archive = panel === 'archive'
  const title = archive ? 'Архив записей' : 'Ожидают подтверждения'
  const qc = useQueryClient()
  const query = useQuery({
    queryKey: ['appointments', 'work-panel', userId, panel, salon?.organizationId, salon?.branchId],
    queryFn: () => {
      if (archive || !salon) return apiRequest<{ items: WorkAppointment[] }>(
        `/v1/appointments/mine?role=master${archive ? '&hidden=1' : '&status=pending_confirmation'}`, { token },
      )
      // The queue is branch-scoped, but independent of the dates currently open in the grid.
      const params = new URLSearchParams({
        organization_id: salon.organizationId,
        branch_id: salon.branchId,
        from: '0001-01-01T00:00:00Z',
        to: '9999-12-31T23:59:59Z',
        status: 'pending_confirmation',
      })
      return apiRequest<{ items: WorkAppointment[] }>(`/v1/calendar/appointments?${params}`, { token })
    },
    enabled: Boolean(token && userId),
    retry: false,
  })
  const restore = useMutation({
    mutationFn: (id: string) => apiRequest(`/v1/appointments/${id}/unhide`, { method: 'POST', token }),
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
  const items = (query.data?.items ?? [])
    .filter((item) => archive || (item.status === 'pending_confirmation' && (!salon || item.branch_id === salon.branchId)))
    .sort((a, b) => archive ? Date.parse(b.starts_at) - Date.parse(a.starts_at) : Date.parse(a.starts_at) - Date.parse(b.starts_at))

  return (
    <Modal open onClose={() => { if (!restore.isPending) onClose() }} title={title} size="lg">
      {query.isLoading && <div className="skeleton skeleton-card" aria-label="Загружаем записи" aria-busy="true" />}
      {query.isError && (
        <div className="stack-sm">
          <ErrorBanner error={query.error} fallbackTitle="Не удалось загрузить записи" />
          <button type="button" className="btn btn-secondary" onClick={() => void query.refetch()}>Повторить</button>
        </div>
      )}
      {restore.isError && <ErrorBanner error={restore.error} fallbackTitle="Не удалось вернуть запись" />}
      {query.isSuccess && !items.length && (
        <EmptyState title={archive ? 'Архив пуст' : 'Нет заявок на подтверждение'}
          text={archive ? 'Скрытые записи появятся здесь.' : 'Новые заявки появятся здесь независимо от выбранной даты.'} />
      )}
      {items.length > 0 && (
        <div className="list">
          {items.map((item) => (
            <AppointmentCard
              key={item.id}
              to={`/appointments/${item.id}?from=${panel}${personalPending ? '&scope=personal' : ''}`}
              serviceName={item.service_name}
              personName={item.client_display_name}
              subtitle={[salon ? item.master_display_name : undefined, item.location_name].filter(Boolean).join(' · ')}
              status={item.status}
              startsAt={item.starts_at}
              locationTimezone={item.location_timezone}
              locationCity={item.location_city}
              priceMinor={item.price_minor}
              actions={archive ? (
                <button type="button" className="btn btn-secondary" data-testid={`appointment-unhide-${item.id}`}
                  disabled={restore.isPending} onClick={() => restore.mutate(item.id)}>
                  Вернуть
                </button>
              ) : undefined}
            />
          ))}
        </div>
      )}
    </Modal>
  )
}
