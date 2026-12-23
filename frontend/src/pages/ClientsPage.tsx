import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { AppIcon } from '@/shared/ui/AppIcon'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { MediaImage } from '@/shared/ui/MediaImage'
import { Modal } from '@/shared/ui/Modal'
import { SearchField } from '@/shared/ui/SearchField'
import { apiRequest } from '@/shared/api/client'
import { useCabinet } from '@/shared/lib/cabinet'
import { useAuth } from '@/features/auth/AuthProvider'
import { useMessenger } from '@/features/messenger/MessengerProvider'
import { managesSalonBookings, managedBookingBranch } from '@/pages/calendar-booking'
import { clientPhoneHref } from '@/pages/client-contact'
import './clients.css'

type ClientRow = {
  id: string
  user_id?: string
  display_name: string
  phone: string | null
  email: string | null
  contacts_hidden?: boolean
  photo_media_id?: string | null
  segment: string
  visit_count: number
  last_visit_at: string | null
}

const segmentOptions = new Map([
  ['new', 'Новые'],
  ['active', 'Активные'],
  ['lapsed', 'Давно не были'],
  ['unknown', 'Без визитов'],
])

const clientDate = new Intl.DateTimeFormat('ru-RU')

function matchesClientQuery(c: ClientRow, q: string) {
  const needle = q.trim().toLocaleLowerCase('ru')
  if (!needle || c.display_name.toLocaleLowerCase('ru').includes(needle)) return true
  // Don't search hidden contact fields, even if a stale or older payload includes them.
  if (c.contacts_hidden) return false
  return Boolean(c.email?.toLowerCase().includes(needle) || (
    /^[+\d().\s-]+$/.test(needle) && /\d/.test(needle)
    && c.phone?.replace(/\D/g, '').includes(needle.replace(/\D/g, ''))
  ))
}

function lastVisitTime(client: ClientRow) {
  const timestamp = client.last_visit_at ? Date.parse(client.last_visit_at) : NaN
  return Number.isFinite(timestamp) ? timestamp : null
}

export function ClientsPage() {
  const { accessToken, user } = useAuth()
  const cabinet = useCabinet()
  const messenger = useMessenger()
  const [segment, setSegment] = useState('')
  const [sort, setSort] = useState<'recent' | 'name'>('recent')
  const [q, setQ] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)

  const { selectedOrg, selectedBranch, kind } = cabinet
  const managed = managesSalonBookings(selectedOrg, kind)
  const orgId = managed ? selectedOrg?.organization.id : undefined
  const branch = managedBookingBranch(selectedOrg, selectedBranch, kind)
  const invalidBranch = Boolean(managed && selectedBranch && (!branch || branch.active === false))
  const personal = cabinet.capabilities.isMaster && kind !== 'client'
  const canList = managed || personal
  const canInvite = canList && Boolean(user?.roles.includes('master')) && !invalidBranch
    && (!selectedOrg || (selectedOrg.organization.type !== 'supplier'
      && selectedOrg.roles.some((role) => ['owner', 'admin', 'master'].includes(role))))
  const params = new URLSearchParams()
  if (orgId) params.set('organization_id', orgId)
  if (branch?.id) params.set('branch_id', branch.id)
  const path = orgId ? `/v1/clients/directory?${params}` : '/v1/clients/mine'
  const clients = useQuery({
    queryKey: ['clients-mine', user?.id, path],
    queryFn: ({ signal }) => apiRequest<{ items: ClientRow[] }>(path, { token: accessToken, signal }),
    enabled: Boolean(accessToken && user?.id && cabinet.ready && canList && !invalidBranch),
    retry: false,
  })
  const message = useMutation({
    mutationFn: (id: string) => messenger.start({ type: 'client_master', client_user_id: id }),
  })

  const items = clients.data?.items ?? []
  const filtered = items
    .filter((c) => (!segment || c.segment === segment) && matchesClientQuery(c, q))
    .sort((a, b) => (sort === 'recent' ? (lastVisitTime(b) ?? -Infinity) - (lastVisitTime(a) ?? -Infinity) : 0)
      || a.display_name.localeCompare(b.display_name, 'ru'))
  const isFiltered = Boolean(q.trim() || segment)

  return (
    <main className="page stack" data-testid="clients-page">
      <div className="row between wrap gap">
        <div className="stack-sm">
          <h1>Клиенты</h1>
          {managed && <p className="meta">{selectedBranch?.name ?? selectedOrg?.organization.name}</p>}
        </div>
        {canInvite && (
          <Link className="btn btn-primary" to="/clients/invite" data-testid="clients-invite-link">
            <AppIcon name="plus" size={18} />
            Пригласить клиента
          </Link>
        )}
      </div>
      {!canList ? (
        <EmptyState title="Список клиентов недоступен" text="Выберите салон, к которому у вас есть доступ." />
      ) : invalidBranch ? (
        <EmptyState title="Филиал недоступен" text="Выберите действующий филиал салона." />
      ) : (
        <div className="client-directory-toolbar">
          <SearchField
            value={q}
            onChange={setQ}
            label="Поиск клиентов"
            placeholder="Имя, телефон или email"
            clearable
            data-testid="clients-search"
          />
          <button
            className={`btn btn-icon btn-secondary${segment || sort !== 'recent' ? ' client-directory-filter-active' : ''}`}
            type="button"
            aria-label="Сортировка и фильтры"
            title="Сортировка и фильтры"
            aria-haspopup="dialog"
            onClick={() => setFiltersOpen(true)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
              <path d="M4 6h7m4 0h5M4 12h3m4 0h9M4 18h11m4 0h1M11 4v4M7 10v4m8 2v4" />
            </svg>
          </button>
        </div>
      )}

      {canList && !invalidBranch && (clients.isLoading || !cabinet.ready) && (
        <div role="status" className="state-box">Загрузка клиентов…</div>
      )}
      {canList && !invalidBranch && clients.isError && (
        <div className="stack-sm">
          <ErrorBanner error={clients.error} fallbackTitle="Не удалось загрузить клиентов" />
          <button type="button" className="btn btn-secondary" onClick={() => void clients.refetch()}>
            Повторить
          </button>
        </div>
      )}
      {message.isError && <ErrorBanner error={message.error} fallbackTitle="Не удалось открыть переписку" />}
      {canList && !invalidBranch && clients.isSuccess && (
        <>
          <p className="meta" role="status" data-testid="clients-count">
            {isFiltered ? `Найдено: ${filtered.length} из ${items.length}` : `Всего клиентов: ${items.length}`}
          </p>
          {filtered.length === 0 ? (
            <EmptyState
              title={isFiltered ? 'Клиенты не найдены' : 'Клиентов пока нет'}
              text={isFiltered ? 'Измените запрос или фильтр.' : branch ? 'У филиала пока нет связанных карточек.' : undefined}
            />
          ) : (
            <ul className="list client-directory-list">
              {filtered.map((c) => {
                const name = c.display_name.trim() || 'Клиент'
                const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toLocaleUpperCase('ru')
                const lastVisit = lastVisitTime(c)
                const contact = c.contacts_hidden ? null : c.phone?.trim() || c.email?.trim()
                const phone = clientPhoneHref(c.contacts_hidden ? null : c.phone)
                const messageUser = cabinet.master?.id && c.user_id !== user?.id ? c.user_id : undefined
                const segmentName = segmentOptions.get(c.segment)
                return (
                  <li key={c.id} className="list-item client-directory-row">
                    <Link className="client-directory-link" to={`/clients/${encodeURIComponent(c.id)}`}>
                      <div className="media-frame media-frame--avatar client-directory-avatar" aria-hidden="true">
                        <MediaImage mediaId={c.photo_media_id} token={accessToken} fallback={initials} alt="" />
                      </div>
                      <span className="client-directory-info">
                        <span className="client-directory-name">
                          <strong>{name}</strong>
                          {segmentName && <span className="badge badge-default">{segmentName}</span>}
                        </span>
                        <span className="meta">
                          {lastVisit != null ? `Последний визит: ${clientDate.format(lastVisit)}` : `Визитов: ${c.visit_count}`}
                        </span>
                        {contact && <span className="meta">{contact}</span>}
                      </span>
                      <AppIcon className="client-directory-chevron" name="chevronRight" size={18} />
                    </Link>
                    {phone && (
                      <a className="btn btn-secondary btn-icon client-directory-action" href={phone} aria-label={`Позвонить: ${name}`} title="Позвонить">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M22 16.9v3a2 2 0 0 1-2.2 2A18 18 0 0 1 4.1 6.2 2 2 0 0 1 6.1 4h3a2 2 0 0 1 2 1.7l.5 2.7a2 2 0 0 1-.5 2.1l-1.3 1.3a14 14 0 0 0 4.4 4.4l1.3-1.3a2 2 0 0 1 2.1-.5l2.7.5a2 2 0 0 1 1.7 2Z" />
                        </svg>
                      </a>
                    )}
                    {messageUser && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-icon client-directory-action"
                        aria-label={`Написать: ${name}`}
                        title="Написать"
                        disabled={message.isPending}
                        onClick={() => message.mutate(messageUser)}
                      >
                        <AppIcon name="chat" size={19} />
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}

      <Modal open={filtersOpen && canList && !invalidBranch} onClose={() => setFiltersOpen(false)} title="Сортировка и фильтры" size="sm">
        <label className="field">
          <span>Порядок</span>
          <select value={sort} onChange={(e) => setSort(e.target.value === 'name' ? 'name' : 'recent')}>
            <option value="recent">По последнему визиту</option>
            <option value="name">По имени</option>
          </select>
        </label>
        <label className="field">
          <span>Сегмент</span>
          <select value={segment} onChange={(e) => setSegment(e.target.value)}>
            <option value="">Все клиенты</option>
            {[...segmentOptions].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </Modal>
    </main>
  )
}
