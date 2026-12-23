import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useAuth } from '@/features/auth/AuthProvider'
import { weekYmds } from '@/features/owner-home/owner-home-helpers'
import { apiRequest } from '@/shared/api/client'
import { formatMoney } from '@/shared/lib/money'
import { resolveServiceTimezone } from '@/shared/lib/service-timezone'
import { ymdInTimezone } from '@/shared/lib/time'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'

type Visit = {
  starts_at: string
  ends_at: string
  status: string
  service_name: string
  price_minor: number
}

const periods = [
  { value: 'day', label: 'День' },
  { value: 'week', label: 'Неделя' },
  { value: 'month', label: 'Месяц' },
] as const

export function MasterStatisticsPage() {
  const { user, accessToken } = useAuth()
  const [period, setPeriod] = useState<(typeof periods)[number]['value']>('week')
  const visits = useQuery({
    queryKey: ['master-statistics', user?.id],
    queryFn: ({ signal }) => apiRequest<{ items: Visit[] }>('/v1/appointments/mine?role=master', { token: accessToken, signal }),
    enabled: Boolean(accessToken && user?.id),
  })
  const tz = resolveServiceTimezone(undefined, user?.city)
  const today = ymdInTimezone(new Date(), tz)
  const from = period === 'day' ? today : period === 'week' ? weekYmds(tz)[0] : `${today.slice(0, 7)}-01`
  const completed = (visits.data?.items ?? []).filter((item) => {
    if (item.status !== 'completed') return false
    const day = ymdInTimezone(item.starts_at, tz)
    return day >= from && day <= today
  })
  const revenue = completed.reduce((total, item) => total + item.price_minor, 0)
  const minutes = completed.reduce((total, item) => total + Math.max(0, (Date.parse(item.ends_at) - Date.parse(item.starts_at)) / 60000), 0)
  const counts = new Map<string, number>()
  for (const visit of completed) {
    const name = visit.service_name || 'Услуга'
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }

  return (
    <main className="page stack">
      <header className="row between wrap gap">
        <h1>Моя статистика</h1>
        <Link className="btn btn-secondary" to="/master">Профиль мастера</Link>
      </header>
      <div className="segmented" role="radiogroup" aria-label="Период статистики">
        {periods.map(({ value, label }) => (
          <label key={value} className={period === value ? 'is-active' : ''}>
            <input type="radio" name="master-statistics-period" checked={period === value} onChange={() => setPeriod(value)} />
            {label}
          </label>
        ))}
      </div>
      {visits.isLoading && <div className="skeleton skeleton-card" />}
      {visits.isError && <ErrorBanner error={visits.error} fallbackTitle="Не удалось загрузить статистику" />}
      {visits.isSuccess && (
        <>
          <div className="cards-grid">
            <div className="card"><strong>{formatMoney(revenue)}</strong><p className="muted">Стоимость завершённых визитов</p></div>
            <div className="card"><strong>{completed.length}</strong><p className="muted">Завершённые визиты</p></div>
            <div className="card"><strong>{Math.round(minutes)} мин</strong><p className="muted">Время по записи</p></div>
            <div className="card"><strong>{completed.length ? formatMoney(Math.round(revenue / completed.length)) : '—'}</strong><p className="muted">Средняя стоимость</p></div>
          </div>
          <section className="card stack">
            <h2>Услуги</h2>
            {counts.size > 0 ? (
              <ul className="list">
                {[...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => (
                  <li key={name} className="list-item row between"><span>{name}</span><strong>{count}</strong></li>
                ))}
              </ul>
            ) : <p className="muted">За этот период нет завершённых визитов.</p>}
          </section>
        </>
      )}
    </main>
  )
}
