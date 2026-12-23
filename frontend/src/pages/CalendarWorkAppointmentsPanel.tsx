import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { useWorkAppointments } from '@/shared/lib/work-appointments'
import { AppointmentCard } from '@/shared/ui/AppointmentCard'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Modal } from '@/shared/ui/Modal'
import { toast } from '@/shared/ui/Toast'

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
  const query = useWorkAppointments({ panel, userId, token, salon })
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
  const items = query.data ?? []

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
