import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { apiRequest } from '@/shared/api/client'
import { formatUserError } from '@/shared/lib/app-error'
import { useAuth } from '@/features/auth/AuthProvider'
import { useBuyerOrg } from '@/shared/lib/commerce'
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
  id: string
  offers_coworking?: boolean
  chair_count?: number
  cabinet_count?: number
  facilities?: Record<string, boolean>
  facilities_other?: string
  consumables?: Partial<ConsumablesForm>
}

type BranchPhoto = { id: string; media_id: string }

export function SalonSettingsPage() {
  const { accessToken } = useAuth()
  const qc = useQueryClient()
  const { buyerOrgId, buyerOrg, orgs } = useBuyerOrg()
  const [seeContacts, setSeeContacts] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const branchId = buyerOrg?.branches[0]?.id

  useEffect(() => {
    const v = buyerOrg?.organization.masters_see_client_contacts
    if (typeof v === 'boolean') setSeeContacts(v)
  }, [buyerOrg?.organization.masters_see_client_contacts])

  const policy = useMutation({
    mutationFn: () =>
      apiRequest(`/v1/organizations/${buyerOrgId}/contact-policy`, {
        method: 'PATCH',
        token: accessToken,
        body: { masters_see_client_contacts: seeContacts },
      }),
    onSuccess: async () => {
      setOk('Политика контактов обновлена')
      toast.success('Политика контактов обновлена')
      setError(null)
      await qc.invalidateQueries({ queryKey: ['orgs-mine'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось сохранить')),
  })

  if (orgs.isLoading) return <main className="page"><div className="state-box">Загрузка…</div></main>
  if (!buyerOrgId) return <main className="page"><div className="empty-state"><h2>Нужен салон</h2></div></main>

  return (
    <main className="page stack">
      <h1>Настройки салона</h1>
      <p className="muted">{buyerOrg?.organization.name}</p>
      {error && <ErrorBanner error={error} />}
      {ok && <div className="state-box success">{ok}</div>}
      <section className="card stack">
        <h2>
          Показывать контактные данные клиентов мастерам{' '}
          <Hint id="owner-privacy" title="Контакты клиентов">Если выключено, мастера салона не увидят телефон и email клиентов, записавшихся через Salon-X.</Hint>
        </h2>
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
      <CoworkingBranchProfile branchId={branchId} token={accessToken} />
      <ChairManagement orgId={buyerOrgId} branchId={branchId} token={accessToken} />
    </main>
  )
}

function CoworkingBranchProfile({ branchId, token }: { branchId?: string; token?: string | null }) {
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [offers, setOffers] = useState(false)
  const [chairCount, setChairCount] = useState(0)
  const [cabinetCount, setCabinetCount] = useState(0)
  const [facilities, setFacilities] = useState<Record<string, boolean>>({})
  const [facilitiesOther, setFacilitiesOther] = useState('')
  const [consumables, setConsumables] = useState<ConsumablesForm>({
    materials: false, towels: false, collars: false, gloves: false, capes: false, dye: false, custom: [],
  })
  const [customItem, setCustomItem] = useState('')
  const [photoDraft, setPhotoDraft] = useState<string | null>(null)

  const branch = useQuery({
    queryKey: ['branch-coworking', branchId],
    queryFn: () => apiRequest<BranchCoworking>(`/v1/branches/${branchId}`, { token }),
    enabled: Boolean(token && branchId),
  })
  const photos = useQuery({
    queryKey: ['branch-photos', branchId],
    queryFn: () => apiRequest<{ items: BranchPhoto[] }>(`/v1/branches/${branchId}/photos`, { token }),
    enabled: Boolean(token && branchId),
  })

  useEffect(() => {
    const b = branch.data
    if (!b) return
    setOffers(Boolean(b.offers_coworking))
    setChairCount(b.chair_count ?? 0)
    setCabinetCount(b.cabinet_count ?? 0)
    setFacilities(b.facilities ?? {})
    setFacilitiesOther(b.facilities_other ?? '')
    setConsumables({
      materials: Boolean(b.consumables?.materials),
      towels: Boolean(b.consumables?.towels),
      collars: Boolean(b.consumables?.collars),
      gloves: Boolean(b.consumables?.gloves),
      capes: Boolean(b.consumables?.capes),
      dye: Boolean(b.consumables?.dye),
      custom: b.consumables?.custom ?? [],
    })
  }, [branch.data])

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
      toast.success('Коворкинг сохранён')
      await qc.invalidateQueries({ queryKey: ['branch-coworking', branchId] })
      await qc.invalidateQueries({ queryKey: ['orgs-mine'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось сохранить коворкинг')),
  })

  async function attachPhoto(mediaId: string | null) {
    if (!mediaId || !branchId) {
      setPhotoDraft(null)
      return
    }
    try {
      await apiRequest(`/v1/branches/${branchId}/photos`, {
        token,
        body: { media_id: mediaId, sort_order: photos.data?.items.length ?? 0 },
      })
      setPhotoDraft(null)
      toast.success('Фото добавлено')
      await qc.invalidateQueries({ queryKey: ['branch-photos', branchId] })
    } catch (e) {
      setError(formatUserError(e, 'Не удалось загрузить фото'))
      setPhotoDraft(null)
    }
  }

  if (!branchId) {
    return (
      <section className="card stack">
        <h2>Коворкинг филиала</h2>
        <p className="muted">Сначала создайте филиал в «Настройки → Мои салоны».</p>
      </section>
    )
  }

  return (
    <section className="card stack" data-testid="coworking-branch">
      <h2>Коворкинг филиала</h2>
      <p className="muted">Обязательно для сдачи места: фото, состав помещения, число кресел/кабинетов и расходники.</p>
      {error && <ErrorBanner error={error} />}
      <label className="field-check">
        <input type="checkbox" checked={offers} onChange={(e) => setOffers(e.target.checked)} />
        <span>Сдаю место в коворкинг</span>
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
            <div className="row gap wrap">
              {(photos.data?.items ?? []).map((p) => (
                <MediaImage key={p.id} mediaId={p.media_id} token={token} alt="Филиал" className="portfolio-thumb" />
              ))}
            </div>
            <MediaDropzone
              purpose="salon"
              value={photoDraft}
              onChange={(id) => {
                setPhotoDraft(id)
                void attachPhoto(id)
              }}
              label="Добавить фото филиала"
            />
          </div>
        </>
      ) : null}
      <button className="btn btn-primary" type="button" disabled={save.isPending} onClick={() => save.mutate()}>
        Сохранить коворкинг
      </button>
    </section>
  )
}

function ChairManagement({ orgId, branchId, token }: { orgId?: string; branchId?: string; token?: string | null }) {
  const qc = useQueryClient()
  const [name, setName] = useState('Место 1')
  const [note, setNote] = useState('')
  const [listed, setListed] = useState(true)
  const [spaceKind, setSpaceKind] = useState<SpaceKind>('chair')
  const [photoId, setPhotoId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const chairs = useQuery({
    queryKey: ['org-chairs', orgId],
    queryFn: () => apiRequest<{ items: SalonChair[] }>(`/v1/chairs?organization_id=${orgId}`, { token }),
    enabled: Boolean(token && orgId),
  })
  const leases = useQuery({
    queryKey: ['org-leases', orgId],
    queryFn: () => apiRequest<{ items: ChairLease[] }>(`/v1/chair-leases?organization_id=${orgId}`, { token }),
    enabled: Boolean(token && orgId),
  })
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
    onSuccess: () => {
      setError(null)
      toast.success('Место создано')
      setPhotoId(null)
      void qc.invalidateQueries({ queryKey: ['org-chairs'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось создать место')),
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
  const toggleListed = useMutation({
    mutationFn: ({ id, listed_for_rent }: { id: string; listed_for_rent: boolean }) =>
      apiRequest(`/v1/chairs/${id}`, {
        method: 'PATCH',
        token,
        body: { listed_for_rent },
      }),
    onSuccess: () => {
      setError(null)
      toast.success('Публикация обновлена')
      void qc.invalidateQueries({ queryKey: ['org-chairs'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось изменить публикацию')),
  })

  if (!orgId) return null
  if (!branchId) {
    return (
      <section className="card stack" data-testid="chair-admin-missing-branch">
        <h2>Места и кабинеты</h2>
        <p className="muted">Сначала создайте филиал в «Настройки → Мои салоны», затем управляйте местами здесь.</p>
      </section>
    )
  }

  return (
    <>
      <section className="card stack" data-testid="chair-admin">
        <h2>Места и кабинеты</h2>
        <p className="muted">Место = кресло. После аренды мастер закрепляется за выбранным местом.</p>
        {error && <ErrorBanner error={error} />}
        <div className="field">
          <label htmlFor="chair-name">Название</label>
          <input id="chair-name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <fieldset className="stack-sm">
          <legend className="label-text">Тип</legend>
          <div className="segmented" role="radiogroup" aria-label="Тип места">
            <label className={spaceKind === 'chair' ? 'is-active' : ''}>
              <input type="radio" checked={spaceKind === 'chair'} onChange={() => setSpaceKind('chair')} />
              Место
            </label>
            <label className={spaceKind === 'cabinet' ? 'is-active' : ''}>
              <input type="radio" checked={spaceKind === 'cabinet'} onChange={() => setSpaceKind('cabinet')} />
              Кабинет
            </label>
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor="chair-note">Условия аренды</label>
          <input id="chair-note" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <MediaDropzone
          purpose="salon"
          value={photoId}
          onChange={(id) => setPhotoId(id)}
          label="Фото рабочего места"
        />
        <label className="field-check">
          <input type="checkbox" checked={listed} onChange={(e) => setListed(e.target.checked)} />
          <span>Открыть для аренды</span>
        </label>
        <button className="btn btn-primary" type="button" data-testid="create-chair" disabled={create.isPending} onClick={() => create.mutate()}>
          Создать
        </button>
        {(chairs.data?.items ?? []).map((c) => (
          <article key={c.id} className="card stack" data-testid="org-chair">
            <strong>{c.name}</strong>
            <p className="muted">
              {SPACE_KIND_LABELS[c.space_kind || 'chair']} · {c.listed_for_rent ? 'В витрине' : 'Не публикуется'}
            </p>
            {c.photo_media_ids?.[0] ? (
              <MediaImage mediaId={c.photo_media_ids[0]} token={token} alt={c.name} className="portfolio-thumb" />
            ) : null}
            <label className="field-check">
              <input
                type="checkbox"
                data-testid="chair-listed-toggle"
                checked={Boolean(c.listed_for_rent)}
                disabled={toggleListed.isPending}
                onChange={(e) => toggleListed.mutate({ id: c.id, listed_for_rent: e.target.checked })}
              />
              <span>Публиковать в витрине</span>
            </label>
          </article>
        ))}
      </section>
      <section className="card stack">
        <h2>Запросы аренды</h2>
        {(leases.data?.items ?? []).map((l) => (
          <article key={l.id} className="card stack" data-testid="lease-request">
            <strong>{l.chair?.name || 'Место'}</strong>
            <p>{LEASE_LABELS[l.status] || l.status}</p>
            {l.renter_user_id && <p className="muted">Арендатор: {l.renter_user_id}</p>}
            {l.status === 'requested' && (
              <div className="row">
                <button className="btn btn-primary" type="button" data-testid="approve-lease" onClick={() => approve.mutate(l.id)}>Подтвердить</button>
                <button className="btn" type="button" onClick={() => reject.mutate(l.id)}>Отклонить</button>
              </div>
            )}
            {(l.status === 'requested' || l.status === 'active') && (
              <button
                className="btn"
                type="button"
                data-testid="owner-cancel-lease"
                disabled={cancelLease.isPending}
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
