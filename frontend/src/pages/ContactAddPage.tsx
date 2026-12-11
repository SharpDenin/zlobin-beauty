import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/AuthProvider'
import { addContact } from '@/features/contacts/api'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { PageLoading } from '@/shared/ui/PageLoading'
import { toast } from '@/shared/ui/Toast'
import { formatUserError } from '@/shared/lib/app-error'

/** Public landing from contact QR — add the shared user to contacts. */
export function ContactAddPage() {
  const { userId = '' } = useParams()
  const [params] = useSearchParams()
  const name = params.get('name')?.trim() || 'Пользователь Salon-X'
  const { user, accessToken, loading } = useAuth()
  const navigate = useNavigate()
  const next = `/contacts/add/${userId}?name=${encodeURIComponent(name)}`

  const add = useMutation({
    mutationFn: () => addContact(accessToken, { user_id: userId }),
    onSuccess: () => {
      toast.success('Контакт добавлен')
      navigate('/contacts', { replace: true })
    },
  })

  if (loading) return <PageLoading />

  const isSelf = user?.id === userId

  return (
    <div className="app-shell app-shell--auth">
      <div className="page page-narrow stack auth-screen" data-testid="contact-add-page">
        <BrandLogo size="md" />
        <h1>Добавить в контакты</h1>
        <section className="card stack">
          <p>
            <strong>{name}</strong> делится контактом в Salon-X.
          </p>
          {!user ? (
            <>
              <p className="muted">Войдите или зарегистрируйтесь, чтобы добавить человека в список контактов.</p>
              <Link className="btn btn-primary btn-block" to={`/register?next=${encodeURIComponent(next)}`}>
                Зарегистрироваться
              </Link>
              <Link className="btn btn-secondary btn-block" to={`/login?next=${encodeURIComponent(next)}`}>
                Войти
              </Link>
            </>
          ) : isSelf ? (
            <p className="muted">Это ваш QR — покажите его другому человеку, чтобы он добавил вас.</p>
          ) : (
            <>
              {add.isError && <ErrorBanner error={formatUserError(add.error, 'Не удалось добавить контакт')} />}
              <button
                className="btn btn-primary btn-block"
                type="button"
                data-testid="contact-add-submit"
                disabled={add.isPending || !userId}
                onClick={() => add.mutate()}
              >
                {add.isPending ? 'Добавляем…' : 'Добавить в список контактов'}
              </button>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
