import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '@/features/auth/AuthProvider'
import { apiRequest } from '@/shared/api/client'
import { formatUserError } from '@/shared/lib/app-error'
import { useCabinet } from '@/shared/lib/cabinet'
import { useMyOrgs, type OrgItem } from '@/shared/lib/commerce'
import { CreateSalonForm, type CreateSalonPayload } from '@/shared/ui/CreateSalonForm'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Modal } from '@/shared/ui/Modal'
import { toast } from '@/shared/ui/Toast'

const MANAGE_ORG_STORAGE_KEY = 'zb.settings-manage-org'

function readStoredManageId(): string | null {
  try {
    return sessionStorage.getItem(MANAGE_ORG_STORAGE_KEY)
  } catch {
    return null
  }
}

type Readiness = {
  ready: boolean
  missing: string[]
  checks: Array<{ key: string; label: string; ok: boolean; missing?: string }>
}

function ownedSalons(items: OrgItem[]): OrgItem[] {
  return items.filter(
    (o) => o.organization.type !== 'supplier' && o.roles.map((r) => r.toLowerCase()).includes('owner'),
  )
}

export function SettingsSalonsPage() {
  const { accessToken, user } = useAuth()
  const cabinet = useCabinet()
  const qc = useQueryClient()
  const orgs = useMyOrgs()
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  // sessionStorage-backed: survives auth/cabinet remounts without triggering a route navigation.
  const [manageId, setManageIdState] = useState<string | null>(() => readStoredManageId())
  const setManageId = useCallback((id: string | null) => {
    setManageIdState(id)
    try {
      if (id) sessionStorage.setItem(MANAGE_ORG_STORAGE_KEY, id)
      else sessionStorage.removeItem(MANAGE_ORG_STORAGE_KEY)
    } catch {
      /* private mode */
    }
  }, [])

  const owned = useMemo(() => ownedSalons(orgs.data?.items ?? []), [orgs.data?.items])
  const managed = owned.find((o) => o.organization.id === manageId) ?? null
  const [branchNameQuery, setBranchNameQuery] = useState('')

  const create = useMutation({
    mutationFn: async (payload: CreateSalonPayload) => {
      const { phone, ...body } = payload
      const res = await apiRequest<{ organization: { id: string }; branch: { id: string } | null }>(
        '/v1/organizations',
        { token: accessToken, body },
      )
      if (phone && res.branch?.id) {
        await apiRequest(`/v1/branches/${res.branch.id}`, {
          method: 'PATCH',
          token: accessToken,
          body: { phone },
        })
      }
      return res
    },
    onSuccess: async (res) => {
      setError(null)
      setOk('Салон создан.')
      toast.success('Салон создан')
      setShowCreate(false)
      setManageId(res.organization.id)
      cabinet.setSelectedOrgId(res.organization.id)
      if (res.branch?.id) cabinet.setSelectedBranchId(res.branch.id)
      await qc.invalidateQueries({ queryKey: ['orgs-mine'] })
    },
    onError: (e) => {
      setOk(null)
      setError(formatUserError(e, 'Не удалось создать салон'))
    },
  })

  return (
    <section className="stack" data-testid="settings-salons">
      <div className="stack-sm">
        <h2>Мои салоны</h2>
        <p className="muted">Выберите салон и филиал или откройте управление публикацией.</p>
      </div>

      {orgs.isLoading && <div className="state-box">Загрузка…</div>}
      {orgs.isError && <ErrorBanner error={orgs.error} fallbackTitle="Не удалось загрузить салоны" />}
      {error && <ErrorBanner error={error} />}
      {ok && <div className="state-box success" role="status">{ok}</div>}

      {!orgs.isLoading && owned.length === 0 && (
        <div className="state-box">Пока нет салонов. Создайте первый — это не требует профиля мастера.</div>
      )}

      {owned.length > 1 && (
        <label className="field">
          <span>Поиск салона</span>
          <input type="search" value={branchNameQuery} onChange={(event) => setBranchNameQuery(event.target.value)} />
        </label>
      )}
      <div className="list">
        {owned.filter((item) => item.organization.name.toLowerCase().includes(branchNameQuery.trim().toLowerCase())).map((item) => {
          const selected = cabinet.selectedOrg?.organization.id === item.organization.id
          const city = item.organization.city || item.branches[0]?.city || 'Город не указан'
          const branchCount = item.branches.length
          return (
            <article key={item.organization.id} className="list-item stack-sm" data-testid="settings-salon-card">
              <div className="row between gap wrap">
                <div className="stack-sm" style={{ minWidth: 0 }}>
                  <strong>{item.organization.name}</strong>
                  <p className="muted">
                    {city}
                    {item.organization.address_line ? ` · ${item.organization.address_line}` : ''}
                  </p>
                  <p className="muted">
                    {branchCount === 0 ? 'Без филиалов' : `Филиалов: ${branchCount}`}
                    {' · '}
                    {item.organization.published ? 'салон опубликован' : 'салон скрыт'}
                    {selected ? ' · выбран' : ''}
                  </p>
                </div>
                <div className="row gap wrap">
                  {!selected && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => cabinet.setSelectedOrgId(item.organization.id)}
                    >
                      Выбрать
                    </button>
                  )}
                  {selected && <span className="badge badge-success">Активный</span>}
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="settings-manage-salon"
                    onClick={() => {
                      cabinet.setSelectedOrgId(item.organization.id)
                      setManageId(item.organization.id)
                    }}
                  >
                    Управление
                  </button>
                </div>
              </div>
            </article>
          )
        })}
      </div>

      {managed && (
        <SalonManagePanel
          key={managed.organization.id}
          item={managed}
          token={accessToken}
          selectedBranchId={cabinet.selectedBranch?.id}
          onSelectBranch={(branchId) => {
            cabinet.setSelectedOrgId(managed.organization.id)
            cabinet.setSelectedBranchId(branchId)
          }}
          onClose={() => setManageId(null)}
          onChanged={async () => {
            await qc.invalidateQueries({ queryKey: ['orgs-mine'] })
          }}
        />
      )}

      {!showCreate ? (
        <button type="button" className="btn btn-primary" data-testid="settings-create-salon" onClick={() => setShowCreate(true)}>
          Создать салон
        </button>
      ) : (
        <div className="card stack">
          <h3>Новый салон</h3>
          <CreateSalonForm
            pending={create.isPending}
            defaultCity={user?.city || 'Красноярск'}
            onSubmit={async (payload) => { await create.mutateAsync(payload) }}
          />
          <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(false)}>
            Отмена
          </button>
        </div>
      )}

      <p className="muted">
        Кресла и политика контактов — в{' '}
        <Link to="/salon/settings">Настройки салона</Link>.
      </p>
    </section>
  )
}

type OrgClosePreflight = {
  organization_id: string
  organization_name: string
  status: string
  published: boolean
  already_closed: boolean
  active_branches: number
  future_appointments: number
  masters_affected: number
  can_close: boolean
  blockers: Array<{ code: string; label: string; count: number; href?: string }>
}

type OrgCloseResult = {
  organization_id: string
  status: string
  published: boolean
  branches_closed: number
  cancelled_appointments: number
}

function SalonManagePanel({
  item,
  token,
  selectedBranchId,
  onSelectBranch,
  onClose,
  onChanged,
}: {
  item: OrgItem
  token: string | null | undefined
  selectedBranchId?: string
  onSelectBranch: (branchId: string) => void
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const orgId = item.organization.id
  const [error, setError] = useState<string | null>(null)
  const [branchName, setBranchName] = useState('Основной')
  const [branchCity, setBranchCity] = useState(item.organization.city || 'Красноярск')
  const [branchAddress, setBranchAddress] = useState(item.organization.address_line || '')
  const [branchPhone, setBranchPhone] = useState('')
  const [closeOrgOpen, setCloseOrgOpen] = useState(false)
  const [confirmCloseOrg, setConfirmCloseOrg] = useState(false)
  const [closeOrgResult, setCloseOrgResult] = useState<OrgCloseResult | null>(null)
  const [closeOrgError, setCloseOrgError] = useState<unknown>(null)

  const orgReady = useQuery({
    queryKey: ['org-readiness', orgId],
    queryFn: () => apiRequest<Readiness>(`/v1/organizations/${orgId}/readiness`, { token }),
    enabled: Boolean(token && orgId),
  })

  const orgCloseInfo = useQuery({
    queryKey: ['org-close-preflight', orgId],
    queryFn: () => apiRequest<OrgClosePreflight>(`/v1/organizations/${orgId}/close/preflight`, { token }),
    enabled: Boolean(token && orgId && closeOrgOpen && !closeOrgResult),
  })

  const publishOrg = useMutation({
    mutationFn: (published: boolean) =>
      apiRequest(`/v1/organizations/${orgId}`, {
        method: 'PATCH',
        token,
        body: { published },
      }),
    onSuccess: async (_d, published) => {
      setError(null)
      toast.success(published ? 'Салон опубликован' : 'Салон скрыт')
      await onChanged()
      await orgReady.refetch()
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось изменить публикацию салона')),
  })

  const addBranch = useMutation({
    mutationFn: () =>
      apiRequest(`/v1/organizations/${orgId}/branches`, {
        method: 'POST',
        token,
        body: {
          name: branchName,
          city: branchCity,
          address_line: branchAddress,
          phone: branchPhone,
        },
      }),
    onSuccess: async () => {
      setError(null)
      toast.success('Филиал создан (скрыт до публикации)')
      setBranchPhone('')
      await onChanged()
      await orgReady.refetch()
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось создать филиал')),
  })

  const closeOrg = useMutation({
    mutationFn: () =>
      apiRequest<OrgCloseResult>(`/v1/organizations/${orgId}/close`, {
        method: 'POST',
        token,
      }),
    onMutate: () => setCloseOrgError(null),
    onSuccess: async (res) => {
      setCloseOrgResult(res)
      setError(null)
      toast.success('Салон закрыт')
    },
    onError: async (err) => {
      setCloseOrgError(err)
      setConfirmCloseOrg(false)
      await orgCloseInfo.refetch()
    },
  })

  const orgPf = orgCloseInfo.data
  const orgBlocked = (orgPf?.blockers?.length ?? 0) > 0 || orgPf?.can_close === false

  function dismissCloseOrgModal() {
    if (closeOrg.isPending) return
    const done = closeOrgResult?.status === 'closed'
    setCloseOrgOpen(false)
    setConfirmCloseOrg(false)
    setCloseOrgResult(null)
    if (done) {
      void onChanged()
      onClose()
    }
  }

  return (
    <div className="card stack" data-testid="settings-salon-manage">
      <div className="row between gap wrap">
        <h3>{item.organization.name}</h3>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Закрыть</button>
      </div>
      {error && <ErrorBanner error={error} />}
      {orgReady.data && (
        <div className="stack-sm">
          <p className="muted">
            Готовность салона: {orgReady.data.ready ? 'можно публиковать' : `не хватает: ${orgReady.data.missing.join(', ') || '—'}`}
          </p>
          <div className="row gap wrap">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="settings-publish-org"
              disabled={publishOrg.isPending || !orgReady.data.ready || Boolean(item.organization.published)}
              onClick={() => publishOrg.mutate(true)}
            >
              Опубликовать салон
            </button>
            {item.organization.published && (
              <button
                type="button"
                className="btn btn-secondary"
                data-testid="settings-unpublish-org"
                disabled={publishOrg.isPending}
                onClick={() => publishOrg.mutate(false)}
              >
                Скрыть салон
              </button>
            )}
          </div>
        </div>
      )}

      <h4>Филиалы</h4>
      {item.branches.length === 0 && <p className="muted">Филиалов пока нет.</p>}
      {item.branches.map((b) => (
        <BranchManageRow
          key={b.id}
          branch={b}
          token={token}
          selected={b.id === selectedBranchId}
          onSelect={() => onSelectBranch(b.id)}
          onChanged={async () => {
            await onChanged()
            await orgReady.refetch()
          }}
        />
      ))}

      <div className="stack-sm" data-testid="settings-add-branch">
        <h4>Добавить филиал</h4>
        <div className="field">
          <label htmlFor="nb-name">Название</label>
          <input id="nb-name" value={branchName} onChange={(e) => setBranchName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="nb-city">Город</label>
          <input id="nb-city" value={branchCity} onChange={(e) => setBranchCity(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="nb-addr">Адрес</label>
          <input id="nb-addr" value={branchAddress} onChange={(e) => setBranchAddress(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="nb-phone">Телефон</label>
          <input id="nb-phone" value={branchPhone} onChange={(e) => setBranchPhone(e.target.value)} />
        </div>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="settings-create-branch"
          disabled={addBranch.isPending || !branchName.trim() || !branchCity.trim() || !branchAddress.trim()}
          onClick={() => addBranch.mutate()}
        >
          Создать филиал
        </button>
      </div>

      <div className="stack-sm" data-testid="settings-close-salon-block">
        <h4>Закрыть салон</h4>
        <p className="muted">Все филиалы будут закрыты, салон снят с публикации. История сохранится.</p>
        <button
          type="button"
          className="btn btn-secondary"
          data-testid="settings-close-salon"
          onClick={() => { setCloseOrgOpen(true); setConfirmCloseOrg(false); setCloseOrgResult(null); setCloseOrgError(null) }}
        >
          Закрыть салон
        </button>
      </div>

      <Modal
        open={closeOrgOpen}
        onClose={dismissCloseOrgModal}
        title="Закрытие салона"
        size="md"
        closeOnBackdrop={!closeOrg.isPending}
        closeOnEscape={!closeOrg.isPending}
      >
        {orgCloseInfo.isLoading && !closeOrgResult && <div className="state-box">Проверяем последствия…</div>}
        {orgCloseInfo.isError && !closeOrgResult && (
          <div className="stack-sm">
            <ErrorBanner error={orgCloseInfo.error} fallbackTitle="Не удалось загрузить проверку" />
            <button type="button" className="btn btn-secondary" onClick={() => void orgCloseInfo.refetch()}>Повторить проверку</button>
          </div>
        )}
        {Boolean(closeOrgError) && <ErrorBanner error={closeOrgError} fallbackTitle="Не удалось закрыть салон" />}
        {orgPf && !closeOrgResult && (
          <div className="stack" data-testid="org-close-preflight">
            <p>
              Салон <strong style={{ overflowWrap: 'anywhere' }}>{orgPf.organization_name}</strong>
            </p>
            <ul className="stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
              <li>Активных филиалов: {orgPf.active_branches}</li>
              <li>Будущих записей к отмене: {orgPf.future_appointments}</li>
              <li>Затронутых мастеров: {orgPf.masters_affected}</li>
            </ul>
            {orgBlocked && (orgPf.blockers?.length ?? 0) > 0 && (
              <div className="stack-sm" data-testid="org-close-blockers">
                <p className="muted">Закрытие недоступно, пока не завершены операции:</p>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {orgPf.blockers.map((b) => (
                    <li key={b.code}>
                      {b.label}: {b.count}
                      {b.href ? <>{' '}<Link to={b.href}>Открыть</Link></> : null}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!orgBlocked && orgPf.can_close && (
              <label className="row gap" style={{ alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  data-testid="org-close-confirm"
                  checked={confirmCloseOrg}
                  onChange={(e) => setConfirmCloseOrg(e.target.checked)}
                  style={{ marginTop: 4, minWidth: 20, minHeight: 20 }}
                />
                <span>
                  Понимаю: все филиалы будут закрыты, будущие записи отменены, салон станет недоступен. Данные сохранятся.
                </span>
              </label>
            )}
            {orgPf.already_closed && <p className="muted">Салон уже закрыт.</p>}
          </div>
        )}
        {closeOrgResult && (
          <div className="stack-sm" data-testid="org-close-result">
            <p className="state-box success" role="status">
              Салон закрыт. Филиалов закрыто: {closeOrgResult.branches_closed}
              {closeOrgResult.cancelled_appointments
                ? `. Отменено записей: ${closeOrgResult.cancelled_appointments}`
                : ''}
            </p>
          </div>
        )}
        <div className="row gap wrap" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-secondary" onClick={dismissCloseOrgModal} disabled={closeOrg.isPending}>
            {closeOrgResult ? 'Готово' : 'Отмена'}
          </button>
          {!closeOrgResult && !orgBlocked && orgPf?.can_close && (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="org-close-submit"
              disabled={!confirmCloseOrg || closeOrg.isPending}
              onClick={() => closeOrg.mutate()}
            >
              {closeOrg.isPending ? 'Закрываем…' : 'Закрыть салон'}
            </button>
          )}
        </div>
      </Modal>
    </div>
  )
}

type BranchClosePreflight = {
  branch_id: string
  branch_name: string
  organization_name: string
  active: boolean
  already_closed: boolean
  future_appointments: number
  masters_affected: number
  last_active_branch: boolean
  will_unpublish_org: boolean
  contact_phone: string
  contact_source: string
  contact_display: string
  can_close: boolean
  blockers: Array<{ code: string; label: string; count: number; href?: string }>
  latest_job_id?: string
  latest_job_status?: string
  latest_job_error?: string
}

type BranchCloseJob = {
  id: string
  status: string
  error_message?: string
  org_unpublished?: boolean
  result?: { cancelled_appointments?: number }
}

function BranchManageRow({
  branch,
  token,
  selected,
  onSelect,
  onChanged,
}: {
  branch: OrgItem['branches'][number]
  token: string | null | undefined
  selected: boolean
  onSelect: () => void
  onChanged: () => Promise<void>
}) {
  const qc = useQueryClient()
  const [phone, setPhone] = useState(branch.phone || '')
  const [error, setError] = useState<string | null>(null)
  const [closeOpen, setCloseOpen] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [closeResult, setCloseResult] = useState<BranchCloseJob | null>(null)
  const [closeError, setCloseError] = useState<unknown>(null)

  const ready = useQuery({
    queryKey: ['branch-readiness', branch.id],
    queryFn: () => apiRequest<Readiness>(`/v1/branches/${branch.id}/readiness`, { token }),
    enabled: Boolean(token && branch.id),
    staleTime: 30_000,
  })

  const closeInfo = useQuery({
    queryKey: ['branch-close-preflight', branch.id],
    queryFn: () => apiRequest<BranchClosePreflight>(`/v1/branches/${branch.id}/close/preflight`, { token }),
    enabled: Boolean(token && branch.id),
    staleTime: 30_000,
    refetchOnWindowFocus: !closeOpen,
    refetchInterval: (q) => q.state.data?.latest_job_status === 'running' ? 2000 : false,
  })
  const isClosed = branch.active === false || closeInfo.data?.already_closed === true

  const savePhone = useMutation({
    mutationFn: () =>
      apiRequest(`/v1/branches/${branch.id}`, {
        method: 'PATCH',
        token,
        body: { phone },
      }),
    onSuccess: async () => {
      setError(null)
      toast.success('Телефон филиала сохранён')
      await onChanged()
      await ready.refetch()
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось сохранить телефон')),
  })

  const publish = useMutation({
    mutationFn: (published: boolean) =>
      apiRequest(`/v1/branches/${branch.id}`, {
        method: 'PATCH',
        token,
        body: { published },
      }),
    onSuccess: async (_d, published) => {
      setError(null)
      toast.success(published ? 'Филиал опубликован' : 'Филиал скрыт')
      await onChanged()
      await ready.refetch()
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось изменить публикацию филиала')),
  })

  const closeBranch = useMutation({
    mutationFn: () =>
      apiRequest<BranchCloseJob>(`/v1/branches/${branch.id}/close`, {
        method: 'POST',
        token,
        body: {},
      }),
    onMutate: () => setCloseError(null),
    onSuccess: async (job) => {
      setConfirmClose(false)
      if (job.status === 'completed') {
        setCloseResult(job)
        toast.success('Филиал закрыт')
      }
      if (job.status === 'failed' || job.status === 'blocked') {
        setCloseError('Закрытие не завершено. Проверьте состояние филиала.')
      }
      qc.setQueryData(['branch-close-preflight', branch.id], (previous: BranchClosePreflight | undefined) =>
        previous && {
          ...previous,
          active: job.status === 'completed' ? false : previous.active,
          already_closed: job.status === 'completed' || previous.already_closed,
          can_close: false,
          latest_job_status: job.status,
          latest_job_id: job.id,
        },
      )
      if (job.status !== 'completed') await closeInfo.refetch()
    },
    onError: async (err) => {
      setCloseError(err)
      setConfirmClose(false)
      await closeInfo.refetch()
    },
  })

  const jobStatus = closeResult?.status || closeInfo.data?.latest_job_status
  const needsResume = jobStatus === 'failed' || (isClosed && jobStatus === 'blocked')
  const isRunning = jobStatus === 'running' || closeBranch.isPending

  const openCloseModal = useCallback(() => {
    setError(null)
    setCloseError(null)
    setConfirmClose(false)
    setCloseResult(null)
    setCloseOpen(true)
    void closeInfo.refetch()
  }, [closeInfo.refetch])

  const closeModal = useCallback(() => {
    if (closeBranch.isPending) return
    setCloseOpen(false)
    setConfirmClose(false)
    setCloseResult(null)
    if (isClosed || jobStatus === 'running') void onChanged()
  }, [closeBranch.isPending, isClosed, jobStatus, onChanged])

  const pf = closeOpen ? closeInfo.data : undefined
  const blockers = pf?.blockers ?? []
  const blocked = blockers.length > 0
  const preflightPending = closeOpen && closeInfo.isFetching && !closeInfo.data

  return (
    <article className="card stack-sm" data-testid="settings-branch-row">
      <div className="row between gap" style={{ alignItems: 'flex-start' }}>
        <div className="stack-sm" style={{ minWidth: 0, flex: 1 }}>
          <strong style={{ overflowWrap: 'anywhere' }}>{branch.name}</strong>
          <p className="muted">
            {branch.city}, {branch.address_line}
            {' · '}
            {isRunning ? 'закрытие выполняется' : isClosed || closeResult?.status === 'completed' ? 'закрыт' : branch.published ? 'опубликован' : 'скрыт'}
            {needsResume ? ' · ошибка закрытия' : ''}
          </p>
        </div>
        {(!isClosed || needsResume || closeInfo.isError || isRunning) && closeResult?.status !== 'completed' && (
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            data-testid="settings-close-branch"
            aria-label={isRunning ? `Статус закрытия филиала ${branch.name}` : needsResume ? `Повторить закрытие филиала ${branch.name}` : `Закрыть филиал ${branch.name}`}
            style={{ minWidth: 44, minHeight: 44, flexShrink: 0 }}
            onClick={openCloseModal}
          >
            {isRunning ? '…' : '×'}
          </button>
        )}
      </div>
      {isRunning && (
        <p className="state-box" data-testid="branch-close-running-badge" role="status">
          Закрытие выполняется…
        </p>
      )}
      {needsResume && !isRunning && (
        <p className="state-box" data-testid="branch-close-failed-badge">
          Закрытие не завершено: {closeInfo.data?.latest_job_error || 'повторите операцию'}
        </p>
      )}
      {error && <ErrorBanner error={error} />}
      {ready.data && !ready.data.ready && !isClosed && (
        <p className="muted">Не готов: {ready.data.missing.join(', ')}</p>
      )}
      {!isClosed && closeResult?.status !== 'completed' && (
        <>
          <div className="field">
            <label htmlFor={`bp-${branch.id}`}>Телефон филиала</label>
            <input id={`bp-${branch.id}`} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div className="row gap wrap">
            {selected ? <span className="badge badge-success">Выбран</span> : (
              <button type="button" className="btn btn-secondary" onClick={onSelect}>Выбрать филиал</button>
            )}
            <Link to="/salon/settings?section=workplaces" onClick={onSelect} className="btn btn-secondary">Рабочие места</Link>
            <button type="button" className="btn btn-secondary" disabled={savePhone.isPending} onClick={() => savePhone.mutate()}>
              Сохранить телефон
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="settings-publish-branch"
              disabled={publish.isPending || !ready.data?.ready || Boolean(branch.published)}
              onClick={() => publish.mutate(true)}
            >
              Опубликовать филиал
            </button>
            {branch.published && (
              <button
                type="button"
                className="btn btn-secondary"
                data-testid="settings-unpublish-branch"
                disabled={publish.isPending}
                onClick={() => publish.mutate(false)}
              >
                Скрыть филиал
              </button>
            )}
          </div>
        </>
      )}

      <Modal
        open={closeOpen}
        onClose={closeModal}
        title="Закрытие филиала"
        size="md"
        closeOnBackdrop={!closeBranch.isPending && closeResult?.status !== 'completed'}
        closeOnEscape={!closeBranch.isPending}
      >
        {preflightPending && <div className="state-box">Проверяем последствия…</div>}
        {closeInfo.isError && closeOpen && !closeResult && (
          <div className="stack-sm">
            <ErrorBanner error={closeInfo.error} fallbackTitle="Не удалось загрузить проверку" />
            <button type="button" className="btn btn-secondary" onClick={() => void closeInfo.refetch()}>Повторить проверку</button>
          </div>
        )}
        {Boolean(closeError) && <ErrorBanner error={closeError} fallbackTitle="Не удалось закрыть филиал" />}
        {pf && !closeResult && (
          <div className="stack" data-testid="branch-close-preflight">
            <p>
              Филиал <strong style={{ overflowWrap: 'anywhere' }}>{pf.branch_name}</strong>
            </p>
            <ul className="stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
              <li data-testid="branch-close-future-count">Будущих записей к отмене: {pf.future_appointments}</li>
              <li data-testid="branch-close-masters-count">Затронутых мастеров: {pf.masters_affected}</li>
              <li>Контакт для клиентов: {pf.contact_display}</li>
            </ul>
            {pf.will_unpublish_org && (
              <p className="state-box" data-testid="branch-close-last-branch">
                Это последний активный филиал — салон будет снят с публикации. История сохранится.
              </p>
            )}
            {blocked && (
              <div className="stack-sm" data-testid="branch-close-blockers">
                <p className="muted">Закрытие недоступно, пока не завершены операции:</p>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {blockers.map((b) => (
                    <li key={b.code}>
                      {b.label}: {b.count}
                      {b.href ? (
                        <>
                          {' '}
                          <Link to={b.href}>Открыть</Link>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {pf.latest_job_status === 'running' && (
              <p className="state-box" data-testid="branch-close-running" role="status">
                Закрытие выполняется…
              </p>
            )}
            {(pf.latest_job_status === 'failed' || (pf.already_closed && pf.latest_job_status === 'blocked')) && (
              <p className="state-box" data-testid="branch-close-resume-hint">
                Предыдущая попытка не завершилась{pf.latest_job_error ? `: ${pf.latest_job_error}` : ''}. Можно возобновить.
              </p>
            )}
            {!blocked && pf.can_close && pf.latest_job_status !== 'running' && (
              <label className="row gap" style={{ alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  data-testid="branch-close-confirm"
                  checked={confirmClose}
                  onChange={(e) => setConfirmClose(e.target.checked)}
                  style={{ marginTop: 4, minWidth: 20, minHeight: 20 }}
                />
                <span>
                  {needsResume
                    ? 'Подтверждаю возобновление закрытия филиала.'
                    : 'Понимаю: будущие записи будут отменены, филиал станет недоступен для новых записей, данные сохранятся.'}
                </span>
              </label>
            )}
            {pf.already_closed && pf.latest_job_status === 'completed' && (
              <p className="muted">Филиал уже закрыт.</p>
            )}
          </div>
        )}
        {closeResult && (
          <div className="stack-sm" data-testid="branch-close-result">
            {closeResult.status === 'running' && (
              <p className="state-box" role="status" data-testid="branch-close-running-state">
                Закрытие выполняется…
              </p>
            )}
            {closeResult.status === 'completed' && (
              <p className="state-box success" role="status">
                Филиал закрыт
                {typeof closeResult.result?.cancelled_appointments === 'number'
                  ? `. Отменено записей: ${closeResult.result.cancelled_appointments}`
                  : ''}
                {closeResult.org_unpublished ? '. Салон снят с публикации.' : ''}
              </p>
            )}
            {closeResult.status === 'blocked' && (
              <p className="state-box">Закрытие заблокировано незавершёнными операциями.</p>
            )}
            {closeResult.status === 'failed' && (
              <ErrorBanner error={closeResult.error_message || 'Ошибка закрытия филиала'} />
            )}
          </div>
        )}
        <div className="row gap wrap" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-secondary" onClick={closeModal} disabled={closeBranch.isPending}>
            {closeResult?.status === 'completed' ? 'Готово' : 'Отмена'}
          </button>
          {!closeResult && !blocked && pf && pf.can_close && !closeInfo.isError && pf.latest_job_status !== 'running' && (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="branch-close-submit"
              disabled={!confirmClose || closeBranch.isPending || closeInfo.isFetching}
              onClick={() => closeBranch.mutate()}
            >
              {closeBranch.isPending ? 'Закрываем…' : needsResume ? 'Возобновить закрытие' : 'Закрыть филиал'}
            </button>
          )}
        </div>
      </Modal>
    </article>
  )
}
