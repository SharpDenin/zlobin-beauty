import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { useAuth, homePathForUser, type AuthTokensResponse } from '@/features/auth/AuthProvider'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { PageLoading } from '@/shared/ui/PageLoading'
import { formatUserError, userError } from '@/shared/lib/app-error'

type ClaimPreview = {
  migration_id: string
  status: string
  display_name: string
  source_url: string
}

export function MigrateClaimPage() {
  const { token = '' } = useParams()
  const navigate = useNavigate()
  const { acceptSession } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const preview = useQuery({
    queryKey: ['migration-claim', token],
    queryFn: () => apiRequest<ClaimPreview>(`/v1/account-migrations/claim/${encodeURIComponent(token)}`, { skipAuthRefresh: true }),
    enabled: Boolean(token),
    retry: false,
  })

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setPending(true)
    try {
      const res = await apiRequest<AuthTokensResponse>('/v1/account-migrations/claim', {
        method: 'POST',
        body: { token, email, password, display_name: displayName || undefined },
        skipAuthRefresh: true,
      })
      const user = acceptSession(res)
      navigate(homePathForUser(user), { replace: true })
    } catch (err) {
      setError(formatUserError(userError(err)))
    } finally {
      setPending(false)
    }
  }

  if (preview.isLoading) return <PageLoading />

  return (
    <div className="page auth-page stack">
      <BrandLogo size="lg" />
      <h1>Аккаунт готов</h1>
      <p className="auth-lead">Укажите email и пароль, чтобы войти в перенесённый профиль.</p>
      {preview.isError ? <ErrorBanner error={preview.error} fallbackTitle="Ссылка недействительна или устарела" /> : null}
      {error ? <ErrorBanner error={error} /> : null}
      {preview.data ? (
        <form className="card stack" onSubmit={(e) => void onSubmit(e)}>
          {preview.data.display_name ? (
            <p className="muted">Профиль: {preview.data.display_name}</p>
          ) : null}
          <div className="field">
            <label htmlFor="claim_name">Имя (необязательно)</label>
            <input id="claim_name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="claim_email">Email</label>
            <input
              id="claim_email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="claim_password">Пароль</label>
            <input
              id="claim_password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <button className="btn btn-primary btn-block" type="submit" disabled={pending}>
            {pending ? 'Сохраняем…' : 'Войти в аккаунт'}
          </button>
        </form>
      ) : null}
      <p className="muted">
        <Link to="/login">Уже есть аккаунт?</Link>
      </p>
    </div>
  )
}
