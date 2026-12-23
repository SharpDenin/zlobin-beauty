import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { userError } from '@/shared/lib/app-error'
import { useAuth } from '@/features/auth/AuthProvider'
import { useCabinet } from '@/shared/lib/cabinet'
import { workTypesLabel } from '@/shared/lib/work-types'
import { useFormDraft } from '@/shared/lib/useFormDraft'
import { PageHeader } from '@/app/layout'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { MasterPortrait } from '@/shared/ui/MasterPortrait'
import { Modal } from '@/shared/ui/Modal'
import { toast } from '@/shared/ui/Toast'
import { roleTitle } from '@/features/dashboard/roleTitle'
import '@/features/dashboard/dashboard.css'

const profileSchema = z.object({
  display_name: z.string().min(2, 'Минимум 2 символа'),
  city: z.string().optional(),
})

const ROLE_LABEL: Record<string, string> = {
  client: 'Клиент',
  master: 'Мастер',
  supplier: 'Поставщик',
  salon_admin: 'Администратор',
  system_admin: 'Системный админ',
}

function roleLabel(role: string) {
  return ROLE_LABEL[role] ?? role
}

export function ProfilePage() {
  const { user, accessToken, updateUser } = useAuth()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [roleOpen, setRoleOpen] = useState(false)

  const form = useForm<z.infer<typeof profileSchema>>({
    resolver: zodResolver(profileSchema),
    values: {
      display_name: user?.display_name ?? '',
      city: user?.city ?? '',
    },
  })
  const draft = useFormDraft(form, 'profile-form')

  const save = useMutation({
    mutationFn: (v: z.infer<typeof profileSchema>) =>
      apiRequest<{
        id: string
        display_name: string
        city: string
        email: string | null
        phone: string | null
        roles: string[]
        status: string
        email_verified?: boolean
        phone_verified?: boolean
      }>('/v1/auth/me', {
        method: 'PATCH',
        token: accessToken,
        body: { display_name: v.display_name, city: (v.city ?? '').trim() },
      }),
    onSuccess: (me) => {
      draft.clear()
      updateUser(me)
      setOk('Профиль сохранён')
      toast.success('Профиль сохранён')
      setError(null)
      void qc.invalidateQueries({ queryKey: ['home-masters'] })
    },
    onError: (e) => {
      setOk(null)
      setError(userError(e, 'Не удалось сохранить профиль'))
    },
  })

  const verifyEmail = useMutation({
    mutationFn: () =>
      apiRequest<{ message: string }>('/v1/auth/email-verification/request', {
        method: 'POST',
        token: accessToken,
        body: {},
      }),
    onSuccess: () => {
      setOk('Если нужно, мы отправили письмо для подтверждения email.')
      toast.success('Письмо для подтверждения email отправлено')
      setError(null)
    },
    onError: (e) => {
      setOk(null)
      setError(userError(e, 'Не удалось отправить письмо. Проверьте, что почта настроена на сервере.'))
    },
  })

  const cabinet = useCabinet()
  const workingRole = cabinet.capabilities.isSalonOwner
    ? 'Владелец салона'
    : cabinet.capabilities.isSalonAdmin ? 'Администратор салона' : 'Мастер'
  const photoMediaId = (cabinet.master as { photo_media_id?: string | null } | null)?.photo_media_id ?? null

  return (
    <main className="page stack">
      <PageHeader back={false} title="Профиль" />

      <section className="card profile-hero">
        <MasterPortrait mediaId={photoMediaId} name={user?.display_name ?? ''} token={accessToken} />
        <div className="stack-sm">
          <h2>{user?.display_name}</h2>
          <p className="muted">{roleTitle(cabinet.kind)}</p>
          {cabinet.workTypes.length > 0 && (
            <p className="muted">Форматы: {workTypesLabel(cabinet.workTypes)}</p>
          )}
          <p className="muted">{user?.email ?? 'Email не указан'}</p>
          {user?.email && (
            <p className="muted" data-testid="email-verify-status">
              {user.email_verified ? 'Email подтверждён' : 'Email пока не подтверждён — это не мешает записи и покупкам'}
            </p>
          )}
          <div className="appt-card-meta">
            {(user?.roles ?? []).map((r) => (
              <span key={r} className="badge badge-default">{roleLabel(r)}</span>
            ))}
          </div>
        </div>
      </section>

      {user?.email && !user.email_verified && (
        <section className="card stack" data-testid="email-verify-card">
          <h2>Подтверждение email</h2>
          <p className="muted">Подтверждение необязательно для входа, записи и покупок. Письмо придёт на {user.email}.</p>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={verifyEmail.isPending}
            data-testid="email-verify-resend"
            onClick={() => verifyEmail.mutate()}
          >
            {verifyEmail.isPending ? 'Отправляем…' : 'Отправить письмо ещё раз'}
          </button>
        </section>
      )}

      {cabinet.canUseMasterMode && (
        <section className="card stack">
          <h2>Роль</h2>
          <div className="row gap wrap">
            <button type="button" className="btn btn-secondary" onClick={() => setRoleOpen(true)}>Сменить роль</button>
            {cabinet.kind !== 'client' && <Link className="btn btn-secondary" to="/master">Профиль мастера</Link>}
          </div>
        </section>
      )}
      <Modal open={roleOpen && cabinet.canUseMasterMode} onClose={() => setRoleOpen(false)} title="Выберите роль" size="sm">
        <div className="stack-sm" data-testid="interaction-mode-switch">
          {([
            { mode: 'master', label: workingRole },
            { mode: 'client', label: 'Клиент' },
          ] as const).map(({ mode, label }) => (
            <button key={mode} type="button" className="btn btn-secondary" aria-pressed={cabinet.interactionMode === mode}
              onClick={() => {
                cabinet.setInteractionMode(mode)
                setRoleOpen(false)
                navigate('/')
              }}>
              {label}
            </button>
          ))}
        </div>
      </Modal>

      <section className="card stack">
        <h2>Личные данные</h2>
        {error && <ErrorBanner error={error} />}
        {ok && <div className="state-box success">{ok}</div>}
        <form className="stack" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <div className="field">
            <label htmlFor="display_name">Имя</label>
            <input id="display_name" {...form.register('display_name')} />
            {form.formState.errors.display_name && (
              <span className="error">{form.formState.errors.display_name.message}</span>
            )}
          </div>
          <div className="field">
            <label htmlFor="city">Город</label>
            <input id="city" {...form.register('city')} placeholder="Москва" />
            <span className="hint">Нужен для поиска мастеров рядом</span>
          </div>
          <button className={`btn btn-primary${save.isPending ? ' btn-loading' : ''}`} type="submit" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </form>
      </section>

      <InterfaceHints />

      <section className="card stack">
        <h2>Действия</h2>
        <div className="profile-actions">
          <Link className="btn btn-secondary" to="/settings">Настройки</Link>
          <Link className="btn btn-secondary" to="/settings/account">Аккаунт и выход</Link>
        </div>
      </section>
    </main>
  )
}

function InterfaceHints() {
  const { accessToken } = useAuth()
  const hints = useQuery({
    queryKey: ['me-hints'],
    queryFn: () => apiRequest<{ hints_enabled: boolean }>('/v1/me/hints', { token: accessToken }),
    enabled: Boolean(accessToken),
  })
  const qc = useQueryClient()
  const toggleHints = useMutation({
    mutationFn: () =>
      apiRequest('/v1/me/hints', {
        method: 'PATCH',
        token: accessToken,
        body: { hints_enabled: !(hints.data?.hints_enabled ?? true) },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me-hints'] }),
  })
  return (
    <section className="card stack-sm">
      <h2>Интерфейс</h2>
      <label className="field-check">
        <input
          type="checkbox"
          data-testid="hints-toggle"
          checked={hints.data?.hints_enabled !== false}
          onChange={() => toggleHints.mutate()}
        />
        <span>Подсказки интерфейса</span>
      </label>
    </section>
  )
}
