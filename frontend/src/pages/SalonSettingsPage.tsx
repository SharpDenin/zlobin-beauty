import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { formatUserError } from '@/shared/lib/app-error'
import { useAuth } from '@/features/auth/AuthProvider'
import { useCabinet } from '@/shared/lib/cabinet'
import { useMyOrgs } from '@/shared/lib/commerce'
import { Hint } from '@/shared/ui/Hint'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { toast } from '@/shared/ui/Toast'
import { MediaDropzone } from '@/shared/ui/MediaDropzone'
import { MediaImage } from '@/shared/ui/MediaImage'
import {
  LEASE_LABELS,
  SPACE_KIND_LABELS,
  type ChairLease,
  type SalonChair,
  type SpaceKind,
} from '@/shared/lib/work-mode'

const FACILITY_OPTIONS: { key: string; label: string }[] = [
  { key: 'restroom', label: 'Санузел' },
  { key: 'utility_room', label: 'Подсобка' },
  { key: 'reception', label: 'Ресепшен' },
  { key: 'kitchen', label: 'Кухня' },
  { key: 'shower', label: 'Душ' },
  { key: 'parking', label: 'Парковка' },
]

const CONSUMABLE_OPTIONS: { key: keyof ConsumablesForm; label: string }[] = [
  { key: 'materials', label: 'Материалы' },
  { key: 'towels', label: 'Полотенца' },
  { key: 'collars', label: 'Воротники' },
  { key: 'gloves', label: 'Перчатки' },
  { key: 'capes', label: 'Пеньюары' },
  { key: 'dye', label: 'Краска' },
]

type ConsumablesForm = {
  materials: boolean
  towels: boolean
  collars: boolean
  gloves: boolean
  capes: boolean
  dye: boolean
  custom: string[]
}

type BranchCoworking = {
  branch: {
    id: string
    photo_media_id?: string | null
    facilities?: Record<string, boolean>
    facilities_other?: string
    consumables?: Partial<ConsumablesForm>
  }
  organization_id: string
  active: boolean
  offers_coworking: boolean
  ready: boolean
  chair_count: number
  cabinet_count: number
}

type BranchPhoto = { id: string; media_id: string }
type CoworkingState = 'loading' | 'unavailable' | 'closed' | 'disabled' | 'incomplete' | 'ready'

const PROFILE_STATUS: Record<CoworkingState, string> = {
  loading: 'Проверяем профиль филиала…',
  unavailable: 'Не удалось проверить профиль филиала',
  closed: 'Филиал закрыт. Предложения скрыты.',
  disabled: 'Коворкинг выключен. Предложения скрыты.',
  incomplete: 'Профиль не заполнен. Предложения скрыты.',
  ready: 'Профиль готов. Места и кабинеты публикуются по отдельности.',
}

function RetryState({ message, retry, busy }: { message: string; retry: () => void; busy: boolean }) {
  return (
    <div className="stack-sm">
      <ErrorBanner error={message} />
      <button className="btn btn-secondary" type="button" onClick={retry} disabled={busy}>Повторить</button>
    </div>
  )
}

export function SalonSettingsPage() {
  const { accessToken } = useAuth()
  const { selectedOrg, selectedBranch, setSelectedOrgId } = useCabinet()
  const [params] = useSearchParams()
  const section = params.get('section')
  const workplaces = useRef<HTMLDivElement>(null)
  const orgs = useMyOrgs()
  const owned = (orgs.data?.items ?? []).filter((item) =>
    item.organization.type !== 'supplier' && item.roles.some((role) => role.toLowerCase() === 'owner'),
  )
  const org = owned.find((item) => item.organization.id === selectedOrg?.organization.id)
  const branch = org?.branches.find((item) => item.id === selectedBranch?.id)
  useEffect(() => {
    if (section === 'workplaces' && branch?.id) workplaces.current?.scrollIntoView?.({ block: 'start' })
  }, [section, branch?.id])

  return (
    <main className="page stack">
      <header className="row between wrap gap">
        <h1>Настройки салона</h1>
        <div className="row wrap gap">
          <Link className="btn btn-secondary" to="/salon">К салону</Link>
          <Link className="btn btn-secondary" to="/settings/salons">Филиалы и публикация</Link>
        </div>
      </header>
      {orgs.isPending ? (
        <div className="state-box" role="status">Загружаем салоны…</div>
      ) : orgs.isError ? (
        <RetryState message="Не удалось загрузить ваши салоны" retry={() => void orgs.refetch()} busy={orgs.isFetching} />
      ) : !org ? (
        <section className="card stack">
          <h2>{owned.length ? 'Выберите свой салон' : 'Нужен салон'}</h2>
          <p className="muted">Настройки может изменить только владелец салона.</p>
          {owned.length > 0 && (
            <label className="field">
              <span>Салон</span>
              <select value="" onChange={(e) => setSelectedOrgId(e.target.value)}>
                <option value="" disabled>Выбрать салон</option>
                {owned.map((item) => (
                  <option value={item.organization.id} key={item.organization.id}>{item.organization.name}</option>
                ))}
              </select>
            </label>
          )}
        </section>
      ) : (
        <>
          <p className="muted">{org.organization.name}{branch && ` · ${branch.name}`}</p>
          <ContactPolicy
            key={org.organization.id}
            orgId={org.organization.id}
            initialSeeContacts={org.organization.masters_see_client_contacts ?? true}
            token={accessToken}
          />
          {branch ? (
            <div className="stack" ref={workplaces}>
              <BranchCoworkingSettings
                key={`${org.organization.id}:${branch.id}`}
                orgId={org.organization.id}
                branchId={branch.id}
                branchActive={branch.active !== false}
                token={accessToken}
              />
            </div>
          ) : (
            <section className="card stack" data-testid="chair-admin-missing-branch">
              <h2>Коворкинг филиала</h2>
              <p className="muted">
                {org.branches.length ? 'Выберите действующий филиал этого салона.' : 'Сначала создайте филиал в разделе «Филиалы и публикация».'}
              </p>
            </section>
          )}
        </>
      )}
    </main>
  )
}

function ContactPolicy({ orgId, initialSeeContacts, token }: { orgId: string; initialSeeContacts: boolean; token: string | null }) {
  const qc = useQueryClient()
  const [seeContacts, setSeeContacts] = useState(initialSeeContacts)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  useEffect(() => {
    setSeeContacts(initialSeeContacts)
  }, [initialSeeContacts])

  const policy = useMutation({
    mutationFn: () =>
      apiRequest(`/v1/organizations/${orgId}/contact-policy`, {
        method: 'PATCH',
        token,
        body: { masters_see_client_contacts: seeContacts },
      }),
    onSuccess: async () => {
      setOk('Политика контактов обновлена')
      toast.success('Политика контактов обновлена')
      setError(null)
      await qc.invalidateQueries({ queryKey: ['orgs-mine'] })
    },
    onError: (e) => {
      setOk(null)
      setError(formatUserError(e, 'Не удалось сохранить'))
    },
  })

  return (
    <section className="card stack">
      <h2>
        Показывать контактные данные клиентов мастерам{' '}
        <Hint id="owner-privacy" title="Контакты клиентов">Если выключено, мастера салона не увидят телефон и email клиентов, записавшихся через Salon-X.</Hint>
      </h2>
      {error && <ErrorBanner error={error} />}
      {ok && <div className="state-box success">{ok}</div>}
      <p className="muted">Если выключено, мастера салона не увидят телефон и email клиентов, записавшихся через Salon-X.</p>
      <label className="field-check">
        <input
          type="checkbox"
          data-testid="contact-privacy-toggle"
          checked={seeContacts}
          onChange={(e) => setSeeContacts(e.target.checked)}
        />
        <span>Мастера видят телефон и email клиента</span>
      </label>
      <button className="btn btn-primary" type="button" disabled={policy.isPending} onClick={() => policy.mutate()}>
        Сохранить политику
      </button>
    </section>
  )
}

type BranchSettingsProps = { orgId: string; branchId: string; token: string | null }

function BranchCoworkingSettings({ orgId, branchId, token, branchActive }: BranchSettingsProps & { branchActive: boolean }) {
  const profile = useQuery({
    queryKey: ['branch-coworking', branchId, orgId],
    queryFn: async ({ signal }) => {
      const data = await apiRequest<BranchCoworking>(`/v1/branches/${branchId}/coworking`, { token, signal })
      if (data.branch.id !== branchId || data.organization_id !== orgId) throw new Error('Unexpected branch')
      return data
    },
    enabled: Boolean(token && branchActive),
    staleTime: 0,
  })
  const photos = useQuery({
    queryKey: ['branch-photos', branchId],
    queryFn: ({ signal }) => apiRequest<{ items: BranchPhoto[] }>(`/v1/branches/${branchId}/photos`, { token, signal }),
    enabled: Boolean(token && branchActive && profile.data?.active),
  })
  const status: CoworkingState = !branchActive ? 'closed'
    : profile.isError ? 'unavailable'
    : !profile.data || (profile.isFetching && !profile.isFetchedAfterMount) ? 'loading'
    : !profile.data.active ? 'closed'
    : !profile.data.offers_coworking ? 'disabled'
    : !profile.data.ready ? 'incomplete'
    : 'ready'

  return (
    <>
      <section className="card stack" data-testid="coworking-branch">
        <h2>Коворкинг филиала</h2>
        {status === 'unavailable' ? (
          <RetryState message={PROFILE_STATUS.unavailable} retry={() => void profile.refetch()} busy={profile.isFetching} />
        ) : (
          <p className="muted" role="status">{PROFILE_STATUS[status]}</p>
        )}
        {status !== 'loading' && branchActive && !profile.isError && profile.data?.active && (
          <CoworkingBranchProfile profile={profile.data} photos={photos} branchId={branchId} token={token} />
        )}
      </section>
      <ChairManagement orgId={orgId} branchId={branchId} token={token} profileStatus={status} />
    </>
  )
}

function CoworkingBranchProfile({
  profile, photos, branchId, token,
}: {
  profile: BranchCoworking
  photos: UseQueryResult<{ items: BranchPhoto[] }>
  branchId: string
  token: string | null
}) {
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [offers, setOffers] = useState(profile.offers_coworking)
  const [chairCount, setChairCount] = useState(profile.chair_count)
  const [cabinetCount, setCabinetCount] = useState(profile.cabinet_count)
  const [facilities, setFacilities] = useState(profile.branch.facilities ?? {})
  const [facilitiesOther, setFacilitiesOther] = useState(profile.branch.facilities_other ?? '')
  const [consumables, setConsumables] = useState<ConsumablesForm>({
    materials: Boolean(profile.branch.consumables?.materials),
    towels: Boolean(profile.branch.consumables?.towels),
    collars: Boolean(profile.branch.consumables?.collars),
    gloves: Boolean(profile.branch.consumables?.gloves),
    capes: Boolean(profile.branch.consumables?.capes),
    dye: Boolean(profile.branch.consumables?.dye),
    custom: profile.branch.consumables?.custom ?? [],
  })
  const [customItem, setCustomItem] = useState('')
  const [photoDraft, setPhotoDraft] = useState<string | null>(null)
  const gallery = photos.data?.items ?? []
  const cover = profile.branch.photo_media_id

  const save = useMutation({
    mutationFn: () =>
      apiRequest(`/v1/branches/${branchId}`, {
        method: 'PATCH',
        token,
        body: {
          offers_coworking: offers,
          chair_count: chairCount,
          cabinet_count: cabinetCount,
          facilities,
          facilities_other: facilitiesOther,
          consumables,
        },
      }),
    onSuccess: async () => {
      setError(null)
      toast.success('Профиль коворкинга сохранён')
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['branch-coworking', branchId] }),
        qc.invalidateQueries({ queryKey: ['chair-marketplace'] }),
      ])
    },
    onError: (e) => {
      setError(formatUserError(e, 'Не удалось сохранить коворкинг'))
      void qc.invalidateQueries({ queryKey: ['branch-coworking', branchId] })
    },
  })

  const attachPhoto = useMutation({
    mutationFn: (mediaId: string) =>
      apiRequest(`/v1/branches/${branchId}/photos`, {
        method: 'POST',
        token,
        body: { media_id: mediaId, sort_order: gallery.length },
      }),
    onSuccess: async () => {
      setError(null)
      setPhotoDraft(null)
      toast.success('Фото добавлено')
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['branch-photos', branchId] }),
        qc.invalidateQueries({ queryKey: ['branch-coworking', branchId] }),
        qc.invalidateQueries({ queryKey: ['chair-marketplace'] }),
      ])
    },
    onError: (e) => {
      setError(formatUserError(e, 'Не удалось добавить фото филиала'))
      setPhotoDraft(null)
    },
  })

  return (
    <>
      <p className="muted">Для публикации укажите количество мест, состав помещения и добавьте фото филиала. Расходники можно указать при наличии.</p>
      {error && <ErrorBanner error={error} />}
      <label className="field-check">
        <input type="checkbox" checked={offers} onChange={(e) => setOffers(e.target.checked)} />
        <span>Включить коворкинг для филиала</span>
      </label>
      {offers ? (
        <>
          <div className="row gap wrap">
            <div className="field">
              <label htmlFor="cw-chairs">Кресел (мест)</label>
              <input
                id="cw-chairs"
                type="number"
                min={0}
                value={chairCount}
                onChange={(e) => setChairCount(Number(e.target.value) || 0)}
              />
            </div>
            <div className="field">
              <label htmlFor="cw-cabinets">Кабинетов</label>
              <input
                id="cw-cabinets"
                type="number"
                min={0}
                value={cabinetCount}
                onChange={(e) => setCabinetCount(Number(e.target.value) || 0)}
              />
            </div>
          </div>
          <fieldset className="stack-sm">
            <legend className="label-text">Состав помещения</legend>
            {FACILITY_OPTIONS.map((f) => (
              <label key={f.key} className="field-check">
                <input
                  type="checkbox"
                  checked={Boolean(facilities[f.key])}
                  onChange={(e) => setFacilities((prev) => ({ ...prev, [f.key]: e.target.checked }))}
                />
                <span>{f.label}</span>
              </label>
            ))}
            <div className="field">
              <label htmlFor="cw-fac-other">Прочее</label>
              <input id="cw-fac-other" value={facilitiesOther} onChange={(e) => setFacilitiesOther(e.target.value)} />
            </div>
          </fieldset>
          <fieldset className="stack-sm">
            <legend className="label-text">Расходники</legend>
            {CONSUMABLE_OPTIONS.map((c) => (
              <label key={c.key} className="field-check">
                <input
                  type="checkbox"
                  checked={Boolean(consumables[c.key])}
                  onChange={(e) => setConsumables((prev) => ({ ...prev, [c.key]: e.target.checked }))}
                />
                <span>{c.label}</span>
              </label>
            ))}
            <div className="row gap wrap">
              <div className="field grow">
                <label htmlFor="cw-custom">Добавить расходник</label>
                <input id="cw-custom" value={customItem} onChange={(e) => setCustomItem(e.target.value)} />
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const v = customItem.trim()
                  if (!v) return
                  setConsumables((prev) => ({ ...prev, custom: [...prev.custom, v] }))
                  setCustomItem('')
                }}
              >
                Добавить
              </button>
            </div>
            {consumables.custom.length > 0 ? (
              <ul className="stack-xs">
                {consumables.custom.map((item) => (
                  <li key={item} className="row between">
                    <span>{item}</span>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() =>
                        setConsumables((prev) => ({ ...prev, custom: prev.custom.filter((x) => x !== item) }))
                      }
                    >
                      Удалить
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </fieldset>
          <div className="stack-sm">
            <p className="label-text">Фото филиала</p>
            {photos.isError && (
              <RetryState message="Не удалось загрузить фото филиала" retry={() => void photos.refetch()} busy={photos.isFetching} />
            )}
            <div className="row gap wrap">
              {cover && !gallery.some((p) => p.media_id === cover) && (
                <MediaImage mediaId={cover} token={token} alt="Филиал" className="portfolio-thumb" />
              )}
              {gallery.map((p) => (
                <MediaImage key={p.id} mediaId={p.media_id} token={token} alt="Филиал" className="portfolio-thumb" />
              ))}
            </div>
            <MediaDropzone
              purpose="salon"
              value={photoDraft}
              disabled={attachPhoto.isPending || photos.isPending || photos.isError}
              onChange={(id) => {
                setPhotoDraft(id)
                if (id) attachPhoto.mutate(id)
              }}
              label="Добавить фото филиала"
            />
          </div>
        </>
      ) : null}
      <button className="btn btn-primary" type="button" disabled={save.isPending || attachPhoto.isPending} onClick={() => save.mutate()}>
        Сохранить профиль
      </button>
    </>
  )
}

function ChairManagement({ orgId, branchId, token, profileStatus }: BranchSettingsProps & { profileStatus: CoworkingState }) {
  const qc = useQueryClient()
  const [name, setName] = useState('Место 1')
  const [note, setNote] = useState('')
  const [listed, setListed] = useState(false)
  const [spaceKind, setSpaceKind] = useState<SpaceKind>('chair')
  const [photoId, setPhotoId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const chairs = useQuery({
    queryKey: ['org-chairs', orgId],
    queryFn: ({ signal }) => apiRequest<{ items: SalonChair[] }>(`/v1/chairs?organization_id=${orgId}`, { token, signal }),
    enabled: Boolean(token),
  })
  const leases = useQuery({
    queryKey: ['org-leases', orgId],
    queryFn: ({ signal }) => apiRequest<{ items: ChairLease[] }>(`/v1/chair-leases?organization_id=${orgId}`, { token, signal }),
    enabled: Boolean(token),
  })
  const branchChairs = chairs.data?.items?.filter((item) => item.branch_id === branchId) ?? []
  const branchLeases = leases.data?.items?.filter((item) => item.chair?.branch_id === branchId) ?? []
  const canPublish = profileStatus === 'ready'
  const branchIsActive = canPublish || profileStatus === 'disabled' || profileStatus === 'incomplete'

  function refreshChairs() {
    return Promise.all([
      qc.invalidateQueries({ queryKey: ['org-chairs', orgId] }),
      qc.invalidateQueries({ queryKey: ['chair-marketplace'] }),
    ])
  }

  const create = useMutation({
    mutationFn: () => apiRequest('/v1/chairs', {
      method: 'POST',
      token,
      body: {
        organization_id: orgId,
        branch_id: branchId,
        name,
        description: '',
        listed_for_rent: listed,
        rent_note: note,
        space_kind: spaceKind,
        photo_media_ids: photoId ? [photoId] : [],
      },
    }),
    onSuccess: async () => {
      setError(null)
      toast.success(listed ? 'Предложение опубликовано' : 'Рабочее место создано без публикации')
      setPhotoId(null)
      setListed(false)
      await refreshChairs()
    },
    onError: (e) => {
      setError(formatUserError(e, 'Не удалось создать место'))
      void qc.invalidateQueries({ queryKey: ['branch-coworking', branchId] })
    },
  })
  const approve = useMutation({
    mutationFn: (id: string) => apiRequest(`/v1/chair-leases/${id}/approve`, { method: 'POST', token }),
    onSuccess: () => {
      setError(null)
      toast.success('Аренда подтверждена')
      void qc.invalidateQueries({ queryKey: ['org-leases'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось подтвердить аренду')),
  })
  const reject = useMutation({
    mutationFn: (id: string) => apiRequest(`/v1/chair-leases/${id}/reject`, { method: 'POST', token }),
    onSuccess: () => {
      setError(null)
      toast.success('Запрос аренды отклонён')
      void qc.invalidateQueries({ queryKey: ['org-leases'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось отклонить аренду')),
  })
  const cancelLease = useMutation({
    mutationFn: (id: string) => apiRequest(`/v1/chair-leases/${id}/cancel`, { method: 'POST', token }),
    onSuccess: () => {
      setError(null)
      toast.success('Аренда отменена')
      void qc.invalidateQueries({ queryKey: ['org-leases'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось отменить аренду')),
  })
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; listed_for_rent?: boolean; photo_media_ids?: string[] }) =>
      apiRequest(`/v1/chairs/${id}`, {
        method: 'PATCH',
        token,
        body,
      }),
    onSuccess: async (_, change) => {
      setError(null)
      toast.success(change.photo_media_ids ? 'Фото добавлено' : 'Публикация обновлена')
      await refreshChairs()
    },
    onError: (e) => {
      setError(formatUserError(e, 'Не удалось обновить рабочее место'))
      void qc.invalidateQueries({ queryKey: ['branch-coworking', branchId] })
    },
  })
  const leasePending = approve.isPending || reject.isPending || cancelLease.isPending

  return (
    <>
      <section className="card stack" data-testid="chair-admin">
        <h2>Места и кабинеты</h2>
        <p className="muted">Внешние мастера видят только опубликованные предложения активного филиала с готовым профилем коворкинга.</p>
        {error && <ErrorBanner error={error} />}
        {branchIsActive && (
          <>
            <div className="field">
              <label htmlFor="chair-name">Название *</label>
              <input id="chair-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <fieldset className="stack-sm">
              <legend className="label-text">Тип</legend>
              <div className="segmented">
                <label className={spaceKind === 'chair' ? 'is-active' : ''}>
                  <input type="radio" name="space-kind" checked={spaceKind === 'chair'} onChange={() => setSpaceKind('chair')} />
                  Место
                </label>
                <label className={spaceKind === 'cabinet' ? 'is-active' : ''}>
                  <input type="radio" name="space-kind" checked={spaceKind === 'cabinet'} onChange={() => setSpaceKind('cabinet')} />
                  Кабинет
                </label>
              </div>
            </fieldset>
            <div className="field">
              <label htmlFor="chair-note">Условия аренды</label>
              <input id="chair-note" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <MediaDropzone purpose="salon" value={photoId} onChange={setPhotoId} label="Фото рабочего места" disabled={create.isPending} />
            <label className="field-check">
              <input type="checkbox" checked={listed} disabled={create.isPending || (!canPublish && !listed)} onChange={(e) => setListed(e.target.checked)} />
              <span>Опубликовать в витрине при создании</span>
            </label>
            {listed && !photoId && <p className="muted">Добавьте фото рабочего места для публикации.</p>}
            <button
              className="btn btn-primary" type="button" data-testid="create-chair"
              disabled={create.isPending || !name.trim() || (listed && (!canPublish || !photoId))}
              onClick={() => create.mutate()}
            >
              {listed ? 'Создать и опубликовать' : 'Создать без публикации'}
            </button>
          </>
        )}
        {chairs.isPending && <div className="state-box" role="status">Загружаем рабочие места…</div>}
        {chairs.isError && (
          <RetryState message="Не удалось загрузить рабочие места" retry={() => void chairs.refetch()} busy={chairs.isFetching} />
        )}
        {chairs.isSuccess && branchChairs.length === 0 && <p className="muted">В этом филиале пока нет рабочих мест.</p>}
        {chairs.isSuccess && branchChairs.map((c) => {
          const active = c.status === 'active'
          const visible = active && c.listed_for_rent && canPublish
          const photo = c.photo_media_ids?.[0]
          const listingStatus = !active ? 'Неактивно'
            : !c.listed_for_rent ? 'Не опубликовано'
            : visible ? 'В витрине'
            : profileStatus === 'loading' || profileStatus === 'unavailable' ? 'Видимость не проверена'
            : 'Скрыто из витрины'
          return (
            <article key={c.id} className="card stack" data-testid="org-chair">
              <div className="row gap wrap">
                <strong>{c.name}</strong>
                <span className={`badge ${visible ? 'badge-success' : 'badge-cancelled'}`}>{listingStatus}</span>
              </div>
              <p className="muted">{SPACE_KIND_LABELS[c.space_kind || 'chair']}</p>
              {photo ? (
                <MediaImage mediaId={photo} token={token} alt={c.name} className="portfolio-thumb" />
              ) : active && branchIsActive && (!c.listed_for_rent || canPublish) ? (
                <MediaDropzone
                  purpose="salon"
                  value={null}
                  disabled={update.isPending}
                  onChange={(id) => { if (id) update.mutate({ id: c.id, photo_media_ids: [id] }) }}
                  label="Добавить фото рабочего места"
                />
              ) : null}
              <label className="field-check">
                <input
                  type="checkbox"
                  data-testid="chair-listed-toggle"
                  checked={c.listed_for_rent}
                  disabled={update.isPending || (!c.listed_for_rent && (!active || !canPublish || !photo))}
                  onChange={(e) => update.mutate({ id: c.id, listed_for_rent: e.target.checked })}
                />
                <span>Публиковать в витрине</span>
              </label>
            </article>
          )
        })}
      </section>
      <section className="card stack">
        <h2>Запросы аренды</h2>
        {leases.isPending && <div className="state-box" role="status">Загружаем запросы…</div>}
        {leases.isError && (
          <RetryState message="Не удалось загрузить запросы аренды" retry={() => void leases.refetch()} busy={leases.isFetching} />
        )}
        {leases.isSuccess && branchLeases.length === 0 && <p className="muted">Запросов для этого филиала пока нет.</p>}
        {leases.isSuccess && branchLeases.map((l) => (
          <article key={l.id} className="card stack" data-testid="lease-request">
            <strong>{l.chair?.name || 'Место'}</strong>
            <p>{LEASE_LABELS[l.status] || l.status}</p>
            {l.renter_user_id && <p className="muted">Арендатор: {l.renter_user_id}</p>}
            {l.status === 'requested' && (
              <div className="row">
                <button className="btn btn-primary" type="button" data-testid="approve-lease" disabled={leasePending} onClick={() => approve.mutate(l.id)}>Подтвердить</button>
                <button className="btn" type="button" disabled={leasePending} onClick={() => reject.mutate(l.id)}>Отклонить</button>
              </div>
            )}
            {(l.status === 'requested' || l.status === 'active') && (
              <button
                className="btn"
                type="button"
                data-testid="owner-cancel-lease"
                disabled={leasePending}
                onClick={() => cancelLease.mutate(l.id)}
              >
                Отменить
              </button>
            )}
          </article>
        ))}
      </section>
    </>
  )
}
