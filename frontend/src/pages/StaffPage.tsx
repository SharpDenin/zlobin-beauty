import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { formatUserError } from '@/shared/lib/app-error'
import { useAuth } from '@/features/auth/AuthProvider'
import { useCabinet } from '@/shared/lib/cabinet'
import { inviteRoleLabel, inviteStatusLabel } from '@/shared/lib/invite-status'
import { statusBadgeClass } from '@/shared/lib/status'
import { Hint } from '@/shared/ui/Hint'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Modal } from '@/shared/ui/Modal'
import { Drawer } from '@/shared/ui/Drawer'
import { TimeSelect } from '@/shared/ui/TimeSelect'
import { toast } from '@/shared/ui/Toast'

type Member = { id: string; user_id?: string; role: string; status: string }
type HoursItem = { weekday: number; start_minute: number; end_minute: number }
type InviteRow = {
  id: string
  role: string
  expires_at: string
  max_uses: number
  use_count: number
  revoked_at?: string | null
  created_at: string
  status: string
  accepted_at?: string
  accepted_display_name?: string
}

const WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб']

function minutesToTime(m: number) {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
function timeToMinutes(v: string) {
  const [h, m] = v.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

function roleLabel(role: string) {
  if (role === 'owner') return 'Владелец'
  if (role === 'admin') return 'Администратор'
  return 'Мастер'
}

export function StaffPage() {
  const { selectedOrg, selectedBranch } = useCabinet()
  return <StaffWorkspace key={`${selectedOrg?.organization.id ?? ''}:${selectedBranch?.id ?? ''}`} />
}

function StaffWorkspace() {
  const { accessToken } = useAuth()
  const qc = useQueryClient()
  const cabinet = useCabinet()
  const buyerOrg = cabinet.selectedOrg?.roles.some((role) => ['owner', 'admin'].includes(role.toLowerCase()))
    ? cabinet.selectedOrg
    : null
  const buyerOrgId = buyerOrg?.organization.id
  const [searchParams, setSearchParams] = useSearchParams()
  const [inviteOpen, setInviteOpen] = useState(() => searchParams.get('invite') === '1')
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState('master')
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [selectedMember, setSelectedMember] = useState<Member | null>(null)
  const [hoursDraft, setHoursDraft] = useState<Array<{ weekday: number; start: string; end: string; enabled: boolean }>>(
    [1, 2, 3, 4, 5].map((d) => ({ weekday: d, start: '10:00', end: '19:00', enabled: true })),
  )
  const [dayOff, setDayOff] = useState('')
  const [activeUrl, setActiveUrl] = useState<string | null>(null)
  const [inviteTab, setInviteTab] = useState<'qr' | 'email'>('qr')

  const scheduleUserId = selectedMember?.role === 'master' ? selectedMember.user_id ?? null : null

  useEffect(() => {
    if (searchParams.get('invite') === '1') {
      setInviteOpen(true)
    }
  }, [searchParams])

  function openInvite() {
    setInviteOpen(true)
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('invite', '1')
      return next
    }, { replace: true })
  }

  function closeInvite() {
    setInviteOpen(false)
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('invite')
      return next
    }, { replace: true })
  }

  const staff = useQuery({
    queryKey: ['staff', buyerOrgId],
    queryFn: () => apiRequest<{ items: Member[] }>(`/v1/organizations/${buyerOrgId}/staff`, { token: accessToken }),
    enabled: Boolean(accessToken && buyerOrgId),
  })

  const names = useQuery({
    queryKey: ['staff-names', buyerOrgId, (staff.data?.items ?? []).map((m) => m.user_id).join(',')],
    queryFn: async () => {
      const entries = await Promise.all((staff.data?.items ?? []).map(async (m) => {
        if (!m.user_id) return [m.id, m.role] as const
        try {
          const res = await apiRequest<{ master: { display_name: string; branch_id?: string } }>(`/v1/masters/${m.user_id}`, { token: accessToken })
          return [m.user_id, res.master.display_name, res.master.branch_id] as const
        } catch {
          return [m.user_id, m.role === 'admin' ? 'Администратор' : 'Сотрудник'] as const
        }
      }))
      return entries
    },
    enabled: (staff.data?.items ?? []).length > 0,
  })

  const nameByUser = useMemo(() => {
    const map: Record<string, string> = {}
    for (const row of names.data ?? []) map[row[0]] = String(row[1])
    return map
  }, [names.data])
  const branchByUser = useMemo(() => {
    const map: Record<string, string> = {}
    for (const row of names.data ?? []) {
      if (row.length > 2 && row[2]) map[row[0]] = String(row[2])
    }
    return map
  }, [names.data])

  const selectedBranchId = cabinet.selectedBranch?.id
  const visibleStaff = (staff.data?.items ?? []).filter((m) => {
    if (!selectedBranchId) return true
    if (m.role !== 'master') return true
    const bid = m.user_id ? branchByUser[m.user_id] : ''
    return !bid || bid === selectedBranchId
  })

  const invites = useQuery({
    queryKey: ['salon-invites', buyerOrgId],
    queryFn: () => apiRequest<{ items: InviteRow[] }>(`/v1/organizations/${buyerOrgId}/invites`, { token: accessToken }),
    enabled: Boolean(accessToken && buyerOrgId && inviteOpen),
  })

  const hoursQ = useQuery({
    queryKey: ['staff-hours', buyerOrgId, scheduleUserId],
    queryFn: () =>
      apiRequest<{ items: HoursItem[] }>(
        `/v1/calendar/working-hours?organization_id=${buyerOrgId}&master_user_id=${scheduleUserId}`,
        { token: accessToken },
      ),
    enabled: Boolean(accessToken && buyerOrgId && scheduleUserId),
  })

  const saveHours = useMutation({
    mutationFn: () =>
      apiRequest(`/v1/calendar/working-hours?organization_id=${buyerOrgId}&master_user_id=${scheduleUserId}`, {
        method: 'PUT',
        token: accessToken,
        body: {
          items: hoursDraft.filter((h) => h.enabled).map((h) => ({
            weekday: h.weekday,
            start_minute: timeToMinutes(h.start),
            end_minute: timeToMinutes(h.end),
          })),
        },
      }),
    onSuccess: async () => {
      setOk('Расписание сохранено')
      toast.success('Расписание сохранено')
      setError(null)
      await qc.invalidateQueries({ queryKey: ['staff-hours'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось сохранить расписание')),
  })

  const saveDayOff = useMutation({
    mutationFn: () =>
      apiRequest(`/v1/calendar/schedule-exceptions?organization_id=${buyerOrgId}&master_user_id=${scheduleUserId}`, {
        method: 'PUT',
        token: accessToken,
        body: { items: [{ day: dayOff, is_day_off: true, note: 'Выходной' }] },
      }),
    onSuccess: () => {
      setOk('Выходной добавлен')
      toast.success('Выходной добавлен')
      setError(null)
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось добавить выходной')),
  })

  const invite = useMutation({
    mutationFn: async () => {
      const lookup = await apiRequest<{ user: { id: string } }>('/v1/auth/lookup', {
        token: accessToken,
        body: { email: inviteEmail.trim() },
      })
      return apiRequest(`/v1/organizations/${buyerOrgId}/staff`, {
        token: accessToken,
        body: { user_id: lookup.user.id, role: inviteRole },
      })
    },
    onSuccess: async () => {
      setOk('Сотрудник добавлен')
      toast.success('Сотрудник добавлен')
      setError(null)
      setInviteEmail('')
      await qc.invalidateQueries({ queryKey: ['staff'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось пригласить')),
  })

  const createQr = useMutation({
    mutationFn: () =>
      apiRequest<{ url: string; token: string; id?: string }>(`/v1/organizations/${buyerOrgId}/invites`, {
        token: accessToken,
        body: { role: 'master', hours: 72, max_uses: 1 },
      }),
    onSuccess: async (res) => {
      setActiveUrl(res.url)
      setOk('QR создан. Одноразовый, действует 72 часа.')
      setError(null)
      await qc.invalidateQueries({ queryKey: ['salon-invites', buyerOrgId] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось создать приглашение')),
  })

  const revoke = useMutation({
    mutationFn: (inviteId: string) =>
      apiRequest(`/v1/organizations/${buyerOrgId}/invites/${inviteId}/revoke`, {
        method: 'POST',
        token: accessToken,
      }),
    onSuccess: async () => {
      setOk('Приглашение отозвано')
      setActiveUrl(null)
      await qc.invalidateQueries({ queryKey: ['salon-invites', buyerOrgId] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось отозвать приглашение')),
  })

  const disable = useMutation({
    mutationFn: (userId: string) =>
      apiRequest(`/v1/organizations/${buyerOrgId}/staff/disable`, {
        token: accessToken,
        body: { user_id: userId },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['staff'] })
      setSelectedMember(null)
      toast.success('Сотрудник отключён')
    },
  })

  useEffect(() => {
    const items = hoursQ.data?.items
    if (!items) return
    setHoursDraft([1, 2, 3, 4, 5, 6, 0].map((weekday) => {
      const found = items.find((h) => h.weekday === weekday)
      return found
        ? { weekday, start: minutesToTime(found.start_minute), end: minutesToTime(found.end_minute), enabled: true }
        : { weekday, start: '10:00', end: '19:00', enabled: false }
    }))
  }, [hoursQ.data])

  if (!cabinet.ready) return <main className="page"><div className="state-box">Загрузка…</div></main>
  if (!buyerOrgId) return <main className="page"><div className="empty-state"><h2>Нужен салон</h2></div></main>

  const inviteItems = invites.data?.items ?? []
  const activeInvites = inviteItems.filter((i) => i.status === 'active')
  const memberName = selectedMember
    ? (nameByUser[selectedMember.user_id ?? ''] || roleLabel(selectedMember.role))
    : ''

  return (
    <main className="page stack">
      <div className="row between wrap gap">
        <div className="stack-sm">
          <h1>Команда салона <Hint id="owner-staff" title="Команда">Состав салона. Приглашение — по кнопке, карточка сотрудника открывается по нажатию.</Hint></h1>
          <p className="muted" data-testid="staff-branch-context">{buyerOrg?.organization.name}{cabinet.selectedBranch ? ` · ${cabinet.selectedBranch.name}` : ''}</p>
        </div>
        <div className="row gap wrap">
          <Link className="btn btn-secondary" to="/calendar?view=week&scope=salon">Календарь команды</Link>
          <button className="btn btn-primary" type="button" data-testid="open-invite-master" onClick={openInvite}>
            Пригласить
          </button>
        </div>
      </div>
      {error && !inviteOpen && !selectedMember && <ErrorBanner error={error} />}
      {ok && !inviteOpen && !selectedMember && <div className="state-box success">{ok}</div>}

      <div className="list">
        {staff.isLoading && <div className="state-box">Загрузка…</div>}
        {staff.isError && <ErrorBanner error={staff.error} fallbackTitle="Не удалось загрузить команду" />}
        {staff.isSuccess && visibleStaff.length === 0 && (
          <div className="empty-state">
            <h2>Пока никого нет</h2>
            <p className="muted">Пригласите мастера по QR или добавьте сотрудника по email.</p>
          </div>
        )}
        {visibleStaff.map((m) => {
          const name = nameByUser[m.user_id ?? ''] || roleLabel(m.role)
          return (
            <article
              key={m.id}
              className="list-item row between"
              role="button"
              tabIndex={0}
              data-testid={`staff-member-${m.user_id ?? m.id}`}
              onClick={() => { setSelectedMember(m); setError(null); setOk(null) }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setSelectedMember(m)
                  setError(null)
                  setOk(null)
                }
              }}
            >
              <div>
                <strong>{name}</strong>
                <p className="muted">
                  {roleLabel(m.role)}
                  {' · '}
                  <span className={`badge ${statusBadgeClass(m.status)}`}>{m.status === 'active' ? 'Активен' : 'Отключён'}</span>
                </p>
              </div>
              <span className="muted" aria-hidden="true">›</span>
            </article>
          )
        })}
      </div>

      <Modal
        open={inviteOpen}
        onClose={closeInvite}
        size="lg"
        title="Пригласить в команду"
        label="Приглашение в команду"
      >
        <div className="stack" data-testid="invite-master-page">
          {error && <ErrorBanner error={error} />}
          {ok && <div className="state-box success" role="status">{ok}</div>}

          <div className="segmented segmented--2" role="group" aria-label="Способ приглашения">
            <label className={inviteTab === 'qr' ? 'is-active' : ''}>
              <input type="radio" name="invite-tab" checked={inviteTab === 'qr'} onChange={() => setInviteTab('qr')} />
              QR-код
            </label>
            <label className={inviteTab === 'email' ? 'is-active' : ''}>
              <input type="radio" name="invite-tab" checked={inviteTab === 'email'} onChange={() => setInviteTab('email')} />
              По email
            </label>
          </div>

          {inviteTab === 'qr' ? (
            <div className="stack invite-qr-block">
              <p className="muted">Покажите QR мастеру. После регистрации он привяжется к вашему салону.</p>
              {activeUrl ? (
                <>
                  <img
                    alt="QR для регистрации мастера"
                    width={240}
                    height={240}
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=12&data=${encodeURIComponent(activeUrl)}`}
                  />
                  <p className="muted break-all">{activeUrl}</p>
                  <div className="row wrap gap">
                    <button className="btn btn-secondary" type="button" onClick={() => void navigator.clipboard.writeText(activeUrl)}>Скопировать ссылку</button>
                    <button className="btn btn-primary" type="button" disabled={createQr.isPending} onClick={() => createQr.mutate()}>
                      Новый QR
                    </button>
                  </div>
                </>
              ) : (
                <button className="btn btn-primary" type="button" disabled={createQr.isPending} onClick={() => createQr.mutate()}>
                  {createQr.isPending ? 'Создаём…' : 'Создать QR'}
                </button>
              )}

              <div className="stack-sm">
                <h3>Активные</h3>
                {invites.isLoading && <div className="state-box">Загрузка…</div>}
                {activeInvites.length === 0 && !invites.isLoading && <p className="muted">Нет активных QR.</p>}
                <div className="list">
                  {activeInvites.map((inv) => (
                    <article key={inv.id} className="list-item row between">
                      <div>
                        <strong>{inviteRoleLabel(inv.role)}</strong>
                        <p className="muted">до {new Date(inv.expires_at).toLocaleString('ru-RU')}</p>
                      </div>
                      <button className="btn btn-secondary btn-compact" type="button" disabled={revoke.isPending} onClick={() => revoke.mutate(inv.id)}>
                        Отозвать
                      </button>
                    </article>
                  ))}
                </div>
              </div>

              <div className="stack-sm" data-testid="invite-master-history">
                <h3>История</h3>
                {inviteItems.length === 0 && !invites.isLoading && <p className="muted">История пока пуста.</p>}
                <div className="list">
                  {inviteItems.map((inv) => (
                    <article key={inv.id} className="list-item stack-sm">
                      <div className="row between wrap gap">
                        <strong>{inviteRoleLabel(inv.role)}</strong>
                        <span className="badge">{inviteStatusLabel(inv.status)}</span>
                      </div>
                      <p className="muted" style={{ margin: 0 }}>
                        {new Date(inv.created_at).toLocaleString('ru-RU')}
                        {inv.accepted_display_name ? ` · ${inv.accepted_display_name}` : ''}
                      </p>
                    </article>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="stack">
              <p className="muted">Добавление уже зарегистрированного пользователя по email.</p>
              <div className="field">
                <label htmlFor="invite-email">Email</label>
                <input id="invite-email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="admin1@demo.local" />
              </div>
              <div className="field">
                <label htmlFor="invite-role">Роль</label>
                <select id="invite-role" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}>
                  <option value="master">Мастер</option>
                  <option value="admin">Администратор</option>
                </select>
              </div>
              <button className="btn btn-primary" type="button" disabled={invite.isPending || inviteEmail.trim().length < 5} onClick={() => invite.mutate()}>
                Пригласить
              </button>
            </div>
          )}
        </div>
      </Modal>

      <Drawer
        open={Boolean(selectedMember)}
        onClose={() => setSelectedMember(null)}
        title={memberName || 'Сотрудник'}
        label="Карточка сотрудника"
      >
        {selectedMember && (
          <div className="stack" data-testid="staff-member-card">
            {error && <ErrorBanner error={error} />}
            {ok && <div className="state-box success">{ok}</div>}
            <p className="muted">
              {roleLabel(selectedMember.role)}
              {' · '}
              <span className={`badge ${statusBadgeClass(selectedMember.status)}`}>
                {selectedMember.status === 'active' ? 'Активен' : 'Отключён'}
              </span>
            </p>

            {selectedMember.status === 'active' && selectedMember.role !== 'owner' && selectedMember.user_id && (
              <button
                className="btn btn-secondary"
                type="button"
                onClick={() => disable.mutate(selectedMember.user_id!)}
                disabled={disable.isPending}
              >
                Отключить
              </button>
            )}

            {scheduleUserId && (
              <section className="stack" data-testid="staff-schedule">
                <h3>Расписание</h3>
                <Link className="btn btn-secondary" to={`/calendar?view=week&master=${encodeURIComponent(scheduleUserId)}`}>Календарь мастера</Link>
                <p className="muted">Рабочие часы по дням недели. Если есть записи вне новых часов, изменение будет отклонено.</p>
                {hoursQ.isLoading && <div className="state-box">Загрузка часов…</div>}
                {hoursDraft.map((h) => (
                  <div className="schedule-hours-row" key={h.weekday}>
                    <label className="field-check schedule-hours-day">
                      <input type="checkbox" checked={h.enabled} onChange={(e) => setHoursDraft((cur) => cur.map((x) => x.weekday === h.weekday ? { ...x, enabled: e.target.checked } : x))} />
                      <span>{WEEKDAYS[h.weekday]}</span>
                    </label>
                    <div className="field-pair">
                      <div className="field">
                        <label className="visually-hidden" htmlFor={`staff-h-start-${h.weekday}`}>С</label>
                        <TimeSelect
                          id={`staff-h-start-${h.weekday}`}
                          value={h.start}
                          disabled={!h.enabled}
                          onChange={(start) => setHoursDraft((cur) => cur.map((x) => x.weekday === h.weekday ? { ...x, start } : x))}
                        />
                      </div>
                      <div className="field">
                        <label className="visually-hidden" htmlFor={`staff-h-end-${h.weekday}`}>До</label>
                        <TimeSelect
                          id={`staff-h-end-${h.weekday}`}
                          value={h.end}
                          disabled={!h.enabled}
                          onChange={(end) => setHoursDraft((cur) => cur.map((x) => x.weekday === h.weekday ? { ...x, end } : x))}
                        />
                      </div>
                    </div>
                  </div>
                ))}
                <button className="btn btn-primary" type="button" disabled={saveHours.isPending} onClick={() => saveHours.mutate()}>Сохранить часы</button>
                <div className="field">
                  <label htmlFor="staff-day-off">Выходной</label>
                  <input id="staff-day-off" type="date" value={dayOff} onChange={(e) => setDayOff(e.target.value)} />
                </div>
                <button className="btn btn-secondary" type="button" disabled={!dayOff || saveDayOff.isPending} onClick={() => saveDayOff.mutate()}>Добавить выходной</button>
              </section>
            )}
          </div>
        )}
      </Drawer>
    </main>
  )
}
