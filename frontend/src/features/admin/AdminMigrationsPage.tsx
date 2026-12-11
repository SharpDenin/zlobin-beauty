import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth, type AuthTokensResponse } from '@/features/auth/AuthProvider'
import { adminApi } from './api'
import { formatAdminDate, statusLabel } from './helpers'
import { AdminFilterBar, AdminPagination, AdminSkeleton, AdminTable, SelectFilter } from './ui'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'

function migrationStatusLabel(status: string) {
  switch (status) {
    case 'paid':
      return 'Оплачено'
    case 'in_progress':
      return 'В работе'
    case 'ready_for_claim':
      return 'Ожидает клиента'
    case 'claimed':
      return 'Передано'
    case 'cancelled':
      return 'Отменено'
    default:
      return statusLabel(status)
  }
}

export function AdminMigrationsPage() {
  const { accessToken } = useAuth()
  const [params, setParams] = useSearchParams()
  const q = useQuery({
    queryKey: ['admin-migrations', params.toString()],
    queryFn: () => adminApi.migrations(accessToken, params),
    enabled: Boolean(accessToken),
  })
  const reset = () => setParams(new URLSearchParams())
  return (
    <div className="page stack admin-page">
      <h1>Переносы аккаунтов</h1>
      <AdminFilterBar onReset={reset}>
        <SelectFilter
          name="status"
          label="Статус"
          options={[
            { value: 'paid', label: 'Оплачено' },
            { value: 'in_progress', label: 'В работе' },
            { value: 'ready_for_claim', label: 'Ожидает клиента' },
            { value: 'claimed', label: 'Передано' },
          ]}
        />
      </AdminFilterBar>
      {q.isError ? <ErrorBanner error={q.error} fallbackTitle="Не удалось загрузить заявки" /> : null}
      {q.isLoading ? <AdminSkeleton /> : null}
      {q.data ? (
        <>
          <AdminTable
            emptyTitle="Заявок на перенос нет"
            columns={[
              { key: 'source', label: 'Источник' },
              { key: 'status', label: 'Статус' },
              { key: 'amount', label: 'Сумма' },
              { key: 'created', label: 'Создана', hideOnMobile: true },
            ]}
            rows={(q.data.items ?? []).map((m) => ({
              id: m.id,
              href: `/admin/migrations/${m.id}`,
              cells: {
                source: m.source_url,
                status: migrationStatusLabel(m.status),
                amount: `${m.amount_rub} ₽`,
                created: formatAdminDate(m.created_at),
              },
            }))}
          />
          <AdminPagination total={q.data.total} limit={q.data.limit} />
        </>
      ) : null}
    </div>
  )
}

export function AdminMigrationDetailPage() {
  const { id = '' } = useParams()
  const { accessToken, acceptSession } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [claimUrl, setClaimUrl] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)

  const q = useQuery({
    queryKey: ['admin-migration', id],
    queryFn: () => adminApi.migration(accessToken, id),
    enabled: Boolean(accessToken && id),
  })

  const start = useMutation({
    mutationFn: () => adminApi.startMigration(accessToken, id),
    onSuccess: async () => {
      setError(null)
      await qc.invalidateQueries({ queryKey: ['admin-migration', id] })
    },
    onError: (e) => setError(e),
  })

  const handoff = useMutation({
    mutationFn: () => adminApi.handoffMigration(accessToken, id),
    onSuccess: async (data) => {
      setError(null)
      if (data.claim_url) setClaimUrl(data.claim_url)
      await qc.invalidateQueries({ queryKey: ['admin-migration', id] })
    },
    onError: (e) => setError(e),
  })

  const impersonate = useMutation({
    mutationFn: async () => {
      const draftId = q.data?.draft_user_id
      if (!draftId) throw new Error('no draft user')
      return adminApi.impersonate(accessToken, draftId)
    },
    onSuccess: (res: AuthTokensResponse) => {
      acceptSession(res)
      navigate('/master', { replace: true })
    },
    onError: (e) => setError(e),
  })

  if (q.isLoading) return <div className="page"><AdminSkeleton rows={4} /></div>
  if (q.isError) return <div className="page"><ErrorBanner error={q.error} /></div>
  const m = q.data
  if (!m) return null

  const canStart = m.status === 'paid' || m.status === 'in_progress'
  const canHandoff = m.status === 'paid' || m.status === 'in_progress'
  const canImpersonate = m.status !== 'claimed' && m.status !== 'cancelled'

  return (
    <div className="page stack admin-page">
      <Link to="/admin/migrations">← Переносы</Link>
      <h1>Заявка на перенос</h1>
      {error ? <ErrorBanner error={error} /> : null}
      <section className="card stack">
        <p><span className="muted">Статус</span> {migrationStatusLabel(m.status)}</p>
        <p><span className="muted">Ссылка</span> <a href={m.source_url} target="_blank" rel="noreferrer">{m.source_url}</a></p>
        <p><span className="muted">Комментарий</span> {m.comment || '—'}</p>
        <p><span className="muted">Сумма</span> {m.amount_rub} ₽</p>
        <p><span className="muted">Создана</span> {formatAdminDate(m.created_at)}</p>
        {m.draft_user ? (
          <p>
            <span className="muted">Черновик</span>{' '}
            <Link to={`/admin/users/${m.draft_user_id}`}>{m.draft_user.display_name}</Link>
          </p>
        ) : null}
      </section>
      <section className="card stack">
        <h2>Действия</h2>
        <p className="muted">
          Откройте аккаунт мастера, заполните профиль, портфолио и услуги, затем передайте клиенту.
        </p>
        <div className="row gap wrap">
          {canStart && m.status === 'paid' ? (
            <button type="button" className="btn" disabled={start.isPending} onClick={() => start.mutate()}>
              Взять в работу
            </button>
          ) : null}
          {canImpersonate ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={impersonate.isPending}
              onClick={() => impersonate.mutate()}
            >
              Открыть как пользователь
            </button>
          ) : null}
          {canHandoff ? (
            <button type="button" className="btn btn-primary" disabled={handoff.isPending} onClick={() => handoff.mutate()}>
              Передать клиенту
            </button>
          ) : null}
        </div>
        {claimUrl ? (
          <div className="stack-xs">
            <p className="muted">Ссылка для клиента (покажите один раз):</p>
            <code className="break-all">{claimUrl}</code>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void navigator.clipboard?.writeText(claimUrl)}
            >
              Скопировать
            </button>
          </div>
        ) : null}
      </section>
    </div>
  )
}
