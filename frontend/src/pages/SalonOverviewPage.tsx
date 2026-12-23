import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useAuth } from '@/features/auth/AuthProvider'
import { apiRequest } from '@/shared/api/client'
import { branchLabel } from '@/shared/lib/branch-label'
import { useCabinet } from '@/shared/lib/cabinet'
import { initials } from '@/shared/lib/initials'
import { LEASE_LABELS, SPACE_KIND_LABELS, type ChairLease, type SalonChair } from '@/shared/lib/work-mode'
import { AppIcon } from '@/shared/ui/AppIcon'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { MediaImage } from '@/shared/ui/MediaImage'
import { Modal } from '@/shared/ui/Modal'
import './salon-overview.css'

const APP_URL = 'https://salon-x.ru/'
const APP_QR_FILE = '/salonix-app-qr.svg'

type StaffMember = { user_id: string; role: string; status: string }
type Master = {
  id: string
  display_name: string
  branch_id?: string | null
  photo_media_id?: string | null
  published?: boolean
}

export function SalonOverviewPage() {
  const { accessToken } = useAuth()
  const { selectedOrg, selectedBranch, setSelectedBranchId, can } = useCabinet()
  const [detail, setDetail] = useState<{ id: string; branchId: string } | null>(null)
  const [qrOpen, setQrOpen] = useState(false)
  const canEdit = Boolean(selectedOrg?.roles.some((role) => role.toLowerCase() === 'owner'))
  const orgId = selectedOrg?.organization.id
  const branchId = selectedBranch?.id
  const branches = selectedOrg?.branches.filter((branch) => branch.active !== false) ?? []

  const team = useQuery({
    queryKey: ['salon-overview-team', orgId],
    queryFn: async ({ signal }) => {
      const staff = await apiRequest<{ items: StaffMember[] }>(`/v1/organizations/${orgId}/staff`, { token: accessToken, signal })
      const masters = (staff.items ?? []).filter((member) => member.status === 'active' && member.role === 'master')
      return Promise.all(masters.map(async ({ user_id }) => {
        try {
          const { master } = await apiRequest<{ master: Master }>(`/v1/masters/${user_id}`, { token: accessToken, signal })
          return { ...master, userId: user_id }
        } catch {
          return null
        }
      }))
    },
    enabled: Boolean(accessToken && orgId && branchId),
  })
  const chairs = useQuery({
    queryKey: ['org-chairs', orgId],
    queryFn: ({ signal }) => apiRequest<{ items: SalonChair[] }>(`/v1/chairs?organization_id=${orgId}`, { token: accessToken, signal }),
    enabled: Boolean(accessToken && orgId && branchId),
  })
  const workplaces = (chairs.data?.items ?? []).filter((chair) => chair.branch_id === branchId)
  const chosen = detail?.branchId === branchId ? workplaces.find((chair) => chair.id === detail?.id) : undefined
  const leases = useQuery({
    queryKey: ['org-leases', orgId],
    queryFn: ({ signal }) => apiRequest<{ items: ChairLease[] }>(`/v1/chair-leases?organization_id=${orgId}`, { token: accessToken, signal }),
    enabled: Boolean(accessToken && orgId && chosen),
  })
  const chairLeases = (leases.data?.items ?? []).filter((lease) => lease.chair_id === chosen?.id && ['requested', 'active'].includes(lease.status))

  if (!selectedOrg) {
    return <main className="page"><EmptyState title="Нет доступного салона" /></main>
  }

  return (
    <main className="page stack" data-testid="salon-overview">
      <header className="stack-sm">
        <p className="eyebrow">Салон</p>
        <h1>{selectedOrg.organization.name}</h1>
        {branches.length > 1 ? (
          <label className="field">
            <span>Филиал</span>
            <select className="location-select" value={branchId ?? ''} onChange={(event) => setSelectedBranchId(event.target.value)}>
              {branches.map((branch) => <option key={branch.id} value={branch.id}>{branchLabel(branch, branches)}</option>)}
            </select>
          </label>
        ) : selectedBranch ? <p className="muted">{branchLabel(selectedBranch, branches)}</p> : null}
      </header>

      <section className="card stack">
        <div className="row between wrap gap">
          <h2>Команда</h2>
          <Link className="btn btn-secondary" to="/staff">Открыть команду</Link>
        </div>
        {team.isFetching && !team.data && <div className="skeleton skeleton-card" />}
        {team.isError && <ErrorBanner error={team.error} fallbackTitle="Не удалось загрузить команду" />}
        <div className="salon-overview-team">
          {team.data?.map((master) => master && master.branch_id === branchId && (
            <Link key={master.userId} className="salon-overview-master"
              to={master.published !== false ? `/masters/${master.id}` : '/staff'}>
              <MediaImage mediaId={master.photo_media_id} alt="" fallback={initials(master.display_name)} className="media-frame media-frame--avatar" />
              <span>{master.display_name}</span>
            </Link>
          ))}
        </div>
        {team.isSuccess && !team.data.some((master) => master?.branch_id === branchId) && <p className="muted">У филиала пока нет мастеров.</p>}
      </section>

      <section className="card stack">
        <div className="row between wrap gap">
          <h2>Рабочие места</h2>
          {canEdit && branchId && <Link className="btn btn-secondary" to="/salon/settings?section=workplaces">Добавить место</Link>}
        </div>
        {chairs.isFetching && !chairs.data && <div className="skeleton skeleton-card" />}
        {chairs.isError && <ErrorBanner error={chairs.error} fallbackTitle="Не удалось загрузить рабочие места" />}
        {!branchId ? <p className="muted">Нет открытых филиалов.</p> : chairs.isSuccess && workplaces.length === 0 ? <p className="muted">Рабочих мест пока нет.</p> : null}
        <div className="salon-overview-places">
          {workplaces.map((chair) => (
            <button key={chair.id} type="button" className="list-item salon-overview-place"
              onClick={() => setDetail({ id: chair.id, branchId: chair.branch_id })}>
              <strong>{chair.name}</strong>
              <span className="muted">{SPACE_KIND_LABELS[chair.space_kind ?? 'chair']}{chair.status !== 'active' ? ' · Неактивно' : ''}</span>
            </button>
          ))}
        </div>
      </section>

      {canEdit && (
        <section className="card stack">
          <h2>Управление</h2>
          <div className="row wrap gap">
            <Link className="btn btn-primary" to="/salon/settings">Настройки салона</Link>
            <Link className="btn btn-secondary" to="/settings/salons">Филиалы и публикация</Link>
            {can('reports') && <Link className="btn btn-secondary" to="/reports">Финансы</Link>}
            <button className="btn btn-secondary" type="button" onClick={() => setQrOpen(true)}>
              <AppIcon name="qr" size={20} /> QR приложения
            </button>
          </div>
        </section>
      )}

      <Modal open={Boolean(chosen)} onClose={() => setDetail(null)} title={chosen?.name ?? 'Рабочее место'} size="sm">
        {chosen && (
          <div className="stack-sm">
            {chosen.description && <p>{chosen.description}</p>}
            {chosen.rent_note && <p>{chosen.rent_note}</p>}
            {leases.isLoading && <div className="skeleton skeleton-card" />}
            {leases.isError && <ErrorBanner error={leases.error} fallbackTitle="Не удалось загрузить аренды" />}
            {leases.isSuccess && chairLeases.length === 0 && <p className="muted">Нет активных аренд и заявок.</p>}
            {chairLeases.map((lease) => (
              <p key={lease.id}>{LEASE_LABELS[lease.status]} · {new Date(lease.starts_at).toLocaleDateString('ru-RU')} — {new Date(lease.ends_at).toLocaleDateString('ru-RU')}</p>
            ))}
            {canEdit && <Link className="btn btn-secondary" to="/salon/settings?section=workplaces" onClick={() => setDetail(null)}>Управление местами</Link>}
          </div>
        )}
      </Modal>
      <Modal open={qrOpen && canEdit} onClose={() => setQrOpen(false)} title="QR приложения" size="sm">
        <div className="stack-sm salon-app-qr">
          <p>Постоянная ссылка на приложение для печати и размещения на фасаде.</p>
          <img src={APP_QR_FILE} width={216} height={216} alt={`QR-код для ${APP_URL}`} />
          <a href={APP_URL}>{APP_URL}</a>
          <a className="btn btn-primary" href={APP_QR_FILE} download>Скачать SVG для печати</a>
        </div>
      </Modal>
    </main>
  )
}
