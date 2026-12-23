import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { notificationHref } from '@/features/notifications/notificationHref'

type Item = {
  id: string
  title: string
  body: string
  read_at: string | null
  created_at: string
  entity_type?: string
  entity_id?: string | null
}

/** Shared home-screen event feed (NOTIF-01). Uses the same notifications API for every role. */
export function NotificationFeed({ limit = 5, className, onNavigate }: { limit?: number; className?: string; onNavigate?: () => void }) {
  const { accessToken } = useAuth()
  const qc = useQueryClient()
  const read = useMutation({
    mutationFn: (id: string) => apiRequest(`/v1/notifications/${id}/read`, { method: 'POST', token: accessToken }),
    onSuccess: async () => {
      await Promise.all(['notifications', 'notification-bubbles'].map(key => qc.invalidateQueries({ queryKey: [key] })))
    },
  })
  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: () => apiRequest<{ items: Item[]; unread_count?: number }>('/v1/notifications', { token: accessToken }),
    enabled: Boolean(accessToken),
  })
  const items = query.data?.items ?? []
  const unread = items.filter((n) => !n.read_at).length

  return (
    <section className={className ?? 'stack'} aria-label="Лента событий" data-testid="notification-feed">
      <div className="row between">
        <h2>
          Уведомления
          {unread > 0 && <span className="badge badge-default" style={{ marginLeft: 8 }}>{unread}</span>}
        </h2>
        <Link to="/notifications" onClick={onNavigate}>Все ›</Link>
      </div>
      {query.isLoading && <div className="state-box">Загрузка…</div>}
      {query.isError && <ErrorBanner error={query.error} fallbackTitle="Не удалось загрузить уведомления" />}
      {query.isSuccess && items.length === 0 && <p className="muted">Пока нет уведомлений</p>}
      <ul className="list" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {items.slice(0, limit).map((n) => (
          <li key={n.id}>
            <Link className={`list-item${!n.read_at ? ' is-unread' : ''}`} to={notificationHref(n)}
              onClick={() => {
                if (!n.read_at) read.mutate(n.id)
                onNavigate?.()
              }}>
              <strong>{n.title}</strong>
              <p className="muted">{n.body}</p>
              {n.created_at && <time className="muted" dateTime={n.created_at}>{new Date(n.created_at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}</time>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
