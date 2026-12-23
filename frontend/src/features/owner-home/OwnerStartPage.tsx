import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { useCabinet } from '@/shared/lib/cabinet'
import { formatMoney } from '@/shared/lib/money'
import { initials } from '@/shared/lib/initials'
import { branchLabel } from '@/shared/lib/branch-label'
import { useWorkAppointments } from '@/shared/lib/work-appointments'
import { uploadMedia } from '@/shared/lib/mediaUpload'
import { cropAspectForPurpose, shouldOpenImageCrop } from '@/shared/lib/imageCrop'
import { ImageCropEditor } from '@/shared/ui/ImageCropEditor'
import { MediaImage } from '@/shared/ui/MediaImage'
import { Overlay } from '@/shared/ui/Overlay'
import { AvatarMenu } from '@/features/owner-home/AvatarMenu'
import { ManagementTiles } from './ManagementTiles'
import { AppIcon, type AppIconName } from '@/shared/ui/AppIcon'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { toast } from '@/shared/ui/Toast'
import { userError } from '@/shared/lib/app-error'
import { useMessengerOptional } from '@/features/messenger/MessengerProvider'
import { NotificationBubbles } from '@/features/notifications/NotificationBubbles'
import {
  appointmentOnYmd,
  dayNumberForYmd,
  formatOwnerDate,
  homeAudience,
  homeShowsSchedule,
  homeTiles,
  managementChoices,
  type OwnerTile,
  isDemoAccount,
  pendingConfirmLabel,
  scheduleHeadingYmd,
  shortPersonName,
  weekdayLabelForYmd,
  weekYmds,
} from '@/features/owner-home/owner-home-helpers'
import { formatLocalInTimezone, ymdInTimezone, zonedDayBoundsUtc } from '@/shared/lib/time'
import { resolveServiceTimezone } from '@/shared/lib/service-timezone'
import { useMobileLayout } from '@/shared/ui/useMobileLayout'
import '@/features/owner-home/owner-home.css'

type OwnerAppointment = {
  id: string
  service_name: string
  status: string
  starts_at: string
  ends_at?: string
  price_minor: number
  client_display_name?: string
  master_display_name?: string
  branch_id?: string
  location_timezone?: string
  location_city?: string
}

type MasterHero = {
  id?: string
  display_name?: string
  bio?: string
  city?: string
  organization_id?: string | null
  branch_id?: string | null
  specializations?: string[]
  experience_years?: number
  education?: string
  photo_media_id?: string | null
  work_type?: string
  work_types?: string[]
  published?: boolean
  profession_types?: { id: string }[]
}

const TILE_ICONS: Record<string, AppIconName> = {
  staff: 'staff',
  money: 'money',
  warehouse: 'warehouse',
  settings: 'settings',
  clients: 'clients',
  services: 'services',
  calendar: 'calendar',
  chat: 'chat',
}

function ClientMasters({ city }: { city?: string | null }) {
  const place = city?.trim() || 'Москва'
  const masters = useQuery({
    queryKey: ['home-masters', place],
    queryFn: () => apiRequest<{ items: Array<{ id: string; display_name: string; city: string; rating_avg: number }> }>(
      `/v1/masters?city=${encodeURIComponent(place)}`,
    ),
  })
  const items = masters.data?.items?.slice(0, 4) ?? []
  if (!masters.isLoading && items.length === 0) return null
  return (
    <section className="owner-start-notes" aria-label="Мастера рядом">
      <div className="owner-start-day-head">
        <h2>Мастера рядом</h2>
        <Link to="/search">Все ›</Link>
      </div>
      <ul className="owner-start-note-list">
        {items.map((m) => (
          <li key={m.id}>
            <Link className="owner-start-note" to={`/masters/${m.id}`}>
              <strong>{m.display_name}</strong>
              <span>{m.city}{m.rating_avg > 0 ? ` · ${m.rating_avg.toFixed(1)}` : ''}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

function ownerRoleLabel(kind: string, fallback: string): string {
  if (kind === 'salon_owner' || kind === 'chain_owner') return 'Владелец'
  if (kind === 'salon_admin') return 'Администратор'
  return fallback || 'Salon-X'
}

export function OwnerStartPage() {
  const { user, accessToken } = useAuth()
  const cabinet = useCabinet()
  const messenger = useMessengerOptional()
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [cropFile, setCropFile] = useState<File | null>(null)
  const [photoLightbox, setPhotoLightbox] = useState(false)
  const audience = homeAudience(cabinet.kind)
  const isClient = audience === 'client'
  const isSalonAdmin = cabinet.kind === 'salon_admin'
  const showSchedule = homeShowsSchedule(cabinet.kind)
  const calendarWeek = '/calendar?view=week'
  const mobile = useMobileLayout()

  const orgID = cabinet.selectedOrg?.organization.id
  const salonName = cabinet.selectedOrg?.organization.name || user?.display_name || 'Мой салон'
  const homeTz = resolveServiceTimezone(
    cabinet.selectedBranch?.timezone,
    cabinet.selectedBranch?.city || cabinet.selectedOrg?.organization.city || user?.city,
  )
  const days = useMemo(() => weekYmds(homeTz), [homeTz])
  const todayYmd = ymdInTimezone(new Date(), homeTz)
  const [selectedYmd, setSelectedYmd] = useState(todayYmd)
  const rangeFrom = useMemo(() => new Date(zonedDayBoundsUtc(ymdInTimezone(new Date(Date.now() - 7 * 86400000), homeTz), homeTz).startIso), [homeTz])
  const rangeTo = useMemo(() => {
    const endYmd = ymdInTimezone(new Date(Date.now() + 14 * 86400000), homeTz)
    return new Date(zonedDayBoundsUtc(endYmd, homeTz).endIso)
  }, [homeTz])

  const appointments = useQuery({
    queryKey: ['owner-start-appointments', audience, orgID, rangeFrom.toISOString(), rangeTo.toISOString()],
    queryFn: () => {
      if (audience === 'salon') {
        return apiRequest<{ items: OwnerAppointment[] }>(
          `/v1/calendar/appointments?organization_id=${orgID}&from=${encodeURIComponent(rangeFrom.toISOString())}&to=${encodeURIComponent(rangeTo.toISOString())}`,
          { token: accessToken },
        )
      }
      const role = audience === 'client' ? 'client' : 'master'
      return apiRequest<{ items: OwnerAppointment[] }>(`/v1/appointments/mine?role=${role}`, { token: accessToken })
    },
    enabled: Boolean(accessToken && showSchedule && (audience !== 'salon' || orgID)),
  })

  const masterQ = useQuery({
    queryKey: ['me-master-owner-start'],
    queryFn: async () => {
      try {
        return await apiRequest<{ master: MasterHero }>('/v1/me/master', { token: accessToken })
      } catch {
        return { master: {} as MasterHero }
      }
    },
    enabled: Boolean(accessToken && (audience === 'salon' || audience === 'master')),
    retry: false,
  })

  const items = (appointments.data?.items ?? []).filter((a) => {
    if (audience !== 'salon' || !cabinet.selectedBranch?.id) return true
    return !a.branch_id || a.branch_id === cabinet.selectedBranch.id
  })

  const apptTz = (a: OwnerAppointment) => resolveServiceTimezone(a.location_timezone, a.location_city || cabinet.selectedBranch?.city) || homeTz
  const todayItems = items.filter((a) => appointmentOnYmd(a.starts_at, todayYmd, apptTz(a)) && !a.status.startsWith('cancelled'))
  const dayItems = items
    .filter((a) => appointmentOnYmd(a.starts_at, selectedYmd, apptTz(a)) && !a.status.startsWith('cancelled'))
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())
    .slice(0, 4)
  const salon = audience === 'salon' && orgID && cabinet.selectedBranch?.id
    ? { organizationId: orgID, branchId: cabinet.selectedBranch.id } : undefined
  const queue = useWorkAppointments({
    panel: 'pending', userId: user?.id, token: accessToken, salon,
    enabled: audience === 'master' || Boolean(salon),
  })
  const pending = queue.data ?? items.filter((a) => a.status === 'pending_confirmation')
  const nextAppt = [...items]
    .filter((a) => ['pending_confirmation', 'confirmed', 'in_progress'].includes(a.status)
      && new Date(a.ends_at || a.starts_at).getTime() >= Date.now())
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())[0]

  const bookedMinutes = todayItems.reduce((sum, a) => {
    if (!a.ends_at) return sum
    return sum + Math.max(0, (new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60000)
  }, 0)
  const loadFromAppts = Math.min(100, Math.round((bookedMinutes / (9 * 60)) * 100))
  const revenue = todayItems
    .filter((a) => a.status === 'completed')
    .reduce((sum, a) => sum + (a.price_minor || 0), 0)

  const tiles = homeTiles(cabinet.kind, (f) => cabinet.can(f))
  const tileKey = `zb.management.v1:${user?.id}:${cabinet.kind}:${orgID ?? ''}`

  function renderTiles(items: OwnerTile[]) {
    return (
      <div className="owner-start-tiles">
        {items.map((tile) => (
          <Link key={tile.to} className="owner-start-tile" to={tile.to}>
            <span className="owner-start-chevron" aria-hidden="true">›</span>
            <AppIcon name={TILE_ICONS[tile.icon] ?? 'home'} size={26} />
            <span>{tile.label}</span>
          </Link>
        ))}
      </div>
    )
  }
  const master = masterQ.data?.master
  const displayName = master?.display_name?.trim() || user?.display_name || 'Профиль'
  const photo = master?.photo_media_id
  const canEditPhoto = Boolean(master?.id || master?.display_name)
  const demo = isDemoAccount(user?.email)
  const branches = cabinet.selectedOrg?.branches.filter((b) => b.active !== false) ?? []
  const busyDays = useMemo(() => {
    const set = new Set<string>()
    const branchCity = cabinet.selectedBranch?.city
    for (const a of items) {
      if (a.status.startsWith('cancelled')) continue
      const tz = resolveServiceTimezone(a.location_timezone, a.location_city || branchCity) || homeTz
      set.add(ymdInTimezone(a.starts_at, tz))
    }
    return set
  }, [items, homeTz, cabinet.selectedBranch?.city])

  const title = audience === 'salon'
    ? salonName
    : audience === 'supplier'
      ? (cabinet.selectedOrg?.organization.name || 'Поставки')
      : audience === 'rep'
        ? 'Смена'
        : audience === 'admin'
          ? 'Платформа'
          : audience === 'client'
            ? (user?.display_name ? `Здравствуйте, ${user.display_name}` : 'Здравствуйте!')
            : displayName

  async function saveProfilePhoto(file: File) {
    if (!accessToken || !master) return
    setPhotoBusy(true)
    try {
      const uploaded = await uploadMedia(file, 'profile', accessToken)
      await apiRequest('/v1/me/master', {
        method: 'PUT',
        token: accessToken,
        body: {
          organization_id: master.organization_id ?? '',
          branch_id: master.branch_id ?? '',
          display_name: master.display_name || user?.display_name || '',
          bio: master.bio ?? '',
          specializations: master.specializations ?? [],
          city: master.city || user?.city || '',
          experience_years: master.experience_years ?? 0,
          education: master.education ?? '',
          photo_media_id: uploaded.id,
          work_type: master.work_type ?? '',
          work_types: master.work_types ?? [],
          published: Boolean(master.published),
        },
      })
      await qc.invalidateQueries({ queryKey: ['me-master-owner-start'] })
      await qc.invalidateQueries({ queryKey: ['me-master-cabinet'] })
      toast.success('Фото профиля обновлено')
    } catch (e) {
      toast.error(userError(e, 'Не удалось обновить фото'))
    } finally {
      setPhotoBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function onPhoto(file: File | undefined) {
    if (!file || !accessToken || !master) return
    if (shouldOpenImageCrop(file)) {
      setCropFile(file)
      return
    }
    void saveProfilePhoto(file)
  }

  return (
    <main className="owner-start" data-testid="owner-start-page">
      <NotificationBubbles />

      <div className="owner-start-panel">
        <header className="owner-start-top">
          <div className="owner-start-brand">
            <p className="owner-start-brand-name">Salon-X</p>
            <p className="owner-start-role">{ownerRoleLabel(cabinet.kind, cabinet.label)}</p>
          </div>
          <div className="owner-start-top-right">
            {demo && <span className="owner-start-demo">Демо-данные</span>}
            <button
              className="owner-start-icon-btn"
              type="button"
              aria-label="Открыть сообщения"
              aria-expanded={messenger?.overlayOpen || undefined}
              onClick={() => messenger?.openList()}
            >
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="M5 6.5h14v9.2a1.8 1.8 0 0 1-1.8 1.8H9l-4 2.8v-2.8H5.8A1.8 1.8 0 0 1 4 15.7V6.5Z" strokeLinejoin="round" />
              </svg>
              {(messenger?.unreadTotal ?? 0) > 0 && (
                <span className="owner-start-badge">{messenger!.unreadTotal > 9 ? '9+' : messenger!.unreadTotal}</span>
              )}
            </button>
            <Link className="owner-start-icon-btn" to="/settings/appearance" aria-label="Оформление и фон">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <rect x="4" y="5" width="16" height="14" rx="2" />
                <path d="m8 15 2.5-3 2 2.2L15 11l3 4" strokeLinejoin="round" />
              </svg>
            </Link>
            <AvatarMenu
              photo={Boolean(photo)}
              busy={photoBusy}
              canUpload={canEditPhoto}
              onView={() => setPhotoLightbox(true)}
              onUpload={() => fileRef.current?.click()}
            >
              {photo ? (
                <MediaImage mediaId={photo} token={accessToken} alt={displayName} fallback={initials(displayName)} />
              ) : (
                <span aria-hidden="true">{initials(displayName)}</span>
              )}
            </AvatarMenu>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              aria-hidden
              tabIndex={-1}
              data-testid="home-avatar-file"
              onChange={(e) => {
                onPhoto(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </div>
        </header>

        {photo && (
          <Overlay
            open={photoLightbox}
            onClose={() => setPhotoLightbox(false)}
            closeOnAnyClick
            className="kb-lightbox overlay-scrim"
            label="Фото профиля"
          >
            <MediaImage mediaId={photo} token={accessToken} alt={displayName} />
          </Overlay>
        )}

        <ImageCropEditor
          open={Boolean(cropFile)}
          file={cropFile}
          aspect={cropAspectForPurpose('profile')}
          title="Фото профиля"
          confirmLabel="Сохранить"
          onCancel={() => {
            setCropFile(null)
            if (fileRef.current) fileRef.current.value = ''
          }}
          onPickAnother={() => {
            setCropFile(null)
            requestAnimationFrame(() => fileRef.current?.click())
          }}
          onConfirm={(cropped) => {
            setCropFile(null)
            void saveProfilePhoto(cropped)
          }}
        />

        <section className="owner-start-hero">
          <h1>{title}</h1>
          <p className="owner-start-date">{formatOwnerDate()}</p>
          {audience === 'salon' && branches.length > 1 && (
            <label className="owner-start-location">
              <span>Филиал</span>
              <select
                className="location-select"
                data-testid="home-branch-switcher"
                aria-label="Филиал"
                value={cabinet.selectedBranch?.id ?? ''}
                onChange={(e) => cabinet.setSelectedBranchId(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{branchLabel(b, branches)}</option>
                ))}
              </select>
            </label>
          )}
        </section>

        {showSchedule && (mobile || isClient) && (
          <section className={`saloni-summary owner-start-next${isClient ? '' : ' saloni-only-mobile'}`} aria-label="Ближайшая запись">
            <h2>Ближайшая запись</h2>
            {nextAppt ? (
              <Link to={`/appointments/${nextAppt.id}`}>
                {formatLocalInTimezone(nextAppt.starts_at, apptTz(nextAppt), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {nextAppt.service_name}
                {isClient && nextAppt.master_display_name ? ` · ${nextAppt.master_display_name}` : ''}
              </Link>
            ) : <p>Нет предстоящих записей</p>}
            {!isClient && cabinet.can('calendar') && (
              <Link className="btn btn-primary" to={isSalonAdmin ? '/calendar?panel=booking' : calendarWeek}>
                {isSalonAdmin ? 'Создать запись' : 'Открыть расписание'}
              </Link>
            )}
          </section>
        )}

        {audience === 'salon' && cabinet.can('reports') && (
          <section className="owner-start-kpis" aria-label="Показатели дня">
            <div>
              <strong>{formatMoney(revenue)}</strong>
              <span>Выручка</span>
            </div>
            <div>
              <strong>{loadFromAppts}%</strong>
              <span>Загрузка</span>
            </div>
            <div>
              <strong>{todayItems.length}</strong>
              <span>Записей</span>
            </div>
          </section>
        )}

        {audience === 'salon' && !cabinet.can('reports') && (
          <section className="owner-start-kpis" aria-label="Показатели дня">
            <div>
              <strong>{todayItems.length}</strong>
              <span>Сегодня</span>
            </div>
            <div>
              <strong>{pending.length}</strong>
              <span>Ожидают</span>
            </div>
            <div>
              <strong>{dayItems.length}</strong>
              <span>В списке</span>
            </div>
          </section>
        )}

        {audience === 'master' && (
          <section className="owner-start-kpis" aria-label="Показатели дня">
            <div>
              <strong>{todayItems.length}</strong>
              <span>Сегодня</span>
            </div>
            <div>
              <strong>{pending.length}</strong>
              <span>Ожидают</span>
            </div>
            <div>
              <strong>{nextAppt ? formatLocalInTimezone(nextAppt.starts_at, apptTz(nextAppt)) : '—'}</strong>
              <span>Ближайшая</span>
            </div>
          </section>
        )}

        {showSchedule && !isClient && (
          <section className="owner-start-day" aria-label={scheduleHeadingYmd(selectedYmd, homeTz, todayYmd)}>
            <div className="owner-start-day-head">
              <h2>{scheduleHeadingYmd(selectedYmd, homeTz, todayYmd)}</h2>
              <Link to={audience === 'salon' ? `${calendarWeek}&scope=salon` : calendarWeek}>Все записи ›</Link>
            </div>

            <div className="owner-start-strip" role="listbox" aria-label="Дни недели">
              {days.map((key) => {
                const selected = selectedYmd === key
                const weekday = weekdayLabelForYmd(key, homeTz)
                const hasItems = busyDays.has(key)
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`owner-start-chip${selected ? ' is-selected' : ''}${hasItems ? ' has-items' : ''}`}
                    onClick={() => setSelectedYmd(key)}
                  >
                    <span>{weekday}</span>
                    <strong>{dayNumberForYmd(key)}</strong>
                  </button>
                )
              })}
            </div>

            {appointments.isError && <ErrorBanner error={appointments.error} fallbackTitle="Не удалось загрузить записи" />}
            {appointments.isLoading && (
              <div className="stack-sm">
                <div className="skeleton skeleton-card" />
                <div className="skeleton skeleton-card" />
              </div>
            )}

            {!appointments.isLoading && dayItems.length === 0 && (
              <p className="owner-start-empty">На этот день записей нет</p>
            )}

            <ul className="owner-start-appts">
              {dayItems.map((a) => {
                const time = formatLocalInTimezone(a.starts_at, apptTz(a))
                const person = shortPersonName(a.client_display_name) || 'Клиент'
                const other = shortPersonName(a.master_display_name)
                return (
                  <li key={a.id}>
                    <Link className="owner-start-appt" to={`/appointments/${a.id}`}>
                      <time dateTime={a.starts_at}>{time}</time>
                      <span className="owner-start-appt-body">
                        <strong>{person}</strong>
                        <span>
                          {a.service_name}
                          {other ? ` · ${other}` : ''}
                        </span>
                      </span>
                      <span className="owner-start-chevron" aria-hidden="true">›</span>
                    </Link>
                  </li>
                )
              })}
            </ul>

            {(pending.length > 0 || queue.isError) && (
              <Link className="owner-start-pending" to="/calendar?panel=pending">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" strokeLinecap="round" />
                </svg>
                {queue.isError ? 'Проверить заявки на подтверждение' : pendingConfirmLabel(pending.length)}
              </Link>
            )}

            {!mobile && <Link className="owner-start-cta" to={isSalonAdmin ? '/calendar?panel=booking' : calendarWeek}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
              <span>{isSalonAdmin ? 'Создать запись' : 'Открыть расписание'}</span>
              <span className="owner-start-chevron" aria-hidden="true">›</span>
            </Link>}
          </section>
        )}

        {audience === 'client' && <ClientMasters city={user?.city} />}

        {tiles.length > 0 && (
          <section className="owner-start-manage" aria-label="Управление">
            {audience === 'salon' && user?.id ? (
              <ManagementTiles key={tileKey} storageKey={tileKey} defaults={tiles}
                choices={managementChoices(feature => cabinet.can(feature))}>
                {renderTiles}
              </ManagementTiles>
            ) : (
              <><h2>Быстрые действия</h2>{renderTiles(tiles)}</>
            )}
          </section>
        )}
      </div>
    </main>
  )
}
