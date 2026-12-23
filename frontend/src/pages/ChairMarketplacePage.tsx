import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError, apiRequest } from '@/shared/api/client'
import { formatUserError } from '@/shared/lib/app-error'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { toast } from '@/shared/ui/Toast'
import { useAuth } from '@/features/auth/AuthProvider'
import { datetimeLocalToIso } from '@/shared/lib/time'
import { MediaImage } from '@/shared/ui/MediaImage'
import {
  LEASE_LABELS,
  SPACE_KIND_LABELS,
  type ChairLease,
  type SalonChair,
  type SpaceKind,
} from '@/shared/lib/work-mode'

type BranchInfo = {
  id: string
  name: string
  city?: string
  address_line?: string
  timezone?: string
  photo_media_id?: string | null
  facilities?: Record<string, boolean>
  facilities_other?: string
  consumables?: {
    materials?: boolean
    towels?: boolean
    collars?: boolean
    gloves?: boolean
    capes?: boolean
    dye?: boolean
    custom?: string[]
  }
}

type MarketplaceOffer = SalonChair & { branch: BranchInfo }

const FACILITY_LABELS: Record<string, string> = {
  restroom: 'Санузел',
  utility_room: 'Подсобка',
  reception: 'Ресепшен',
  kitchen: 'Кухня',
  shower: 'Душ',
  parking: 'Парковка',
}

const CONSUMABLE_LABELS: Record<string, string> = {
  materials: 'Материалы',
  towels: 'Полотенца',
  collars: 'Воротники',
  gloves: 'Перчатки',
  capes: 'Пеньюары',
  dye: 'Краска',
}

export function ChairMarketplacePage() {
  const { accessToken, user } = useAuth()
  const qc = useQueryClient()
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<'' | SpaceKind>('')
  const [error, setError] = useState<string | null>(null)

  const chairs = useQuery({
    queryKey: ['chair-marketplace', user?.id, kindFilter],
    queryFn: async ({ signal }) => {
      const data = await apiRequest<{ items: MarketplaceOffer[] }>(
        `/v1/chairs/marketplace${kindFilter ? `?space_kind=${kindFilter}` : ''}`,
        { token: accessToken, signal },
      )
      if (data.items.some((item) => item.branch?.id !== item.branch_id)) throw new Error('Missing coworking branch data')
      return data
    },
    enabled: Boolean(accessToken),
    staleTime: 0,
  })
  const leases = useQuery({
    queryKey: ['my-chair-leases', user?.id],
    queryFn: ({ signal }) => apiRequest<{ items: ChairLease[] }>('/v1/me/chair-leases', { token: accessToken, signal }),
    enabled: Boolean(accessToken),
  })

  const checking = chairs.isPending || (chairs.isFetching && !chairs.isFetchedAfterMount)
  const listed = chairs.isSuccess && !checking ? chairs.data.items : []
  const selectedOffer = listed.find((c) => c.id === selected)

  const request = useMutation({
    mutationFn: (offer: MarketplaceOffer) => {
      const tz = offer.branch.timezone || 'Asia/Krasnoyarsk'
      return apiRequest(`/v1/chairs/${offer.id}/leases`, {
        method: 'POST',
        token: accessToken,
        body: { starts_at: datetimeLocalToIso(start, tz), ends_at: datetimeLocalToIso(end, tz) },
      })
    },
    onSuccess: () => {
      setError(null)
      setSelected(null)
      toast.success('Запрос аренды отправлен')
      void qc.invalidateQueries({ queryKey: ['my-chair-leases'] })
    },
    onError: (e) => {
      setError(formatUserError(e, 'Не удалось отправить запрос'))
      if (e instanceof ApiError && (e.status === 404 || e.code === 'chair_own_salon_lease')) {
        setSelected(null)
        void qc.invalidateQueries({ queryKey: ['chair-marketplace'] })
      }
    },
  })

  const cancelLease = useMutation({
    mutationFn: (id: string) => apiRequest(`/v1/chair-leases/${id}/cancel`, { method: 'POST', token: accessToken }),
    onSuccess: () => {
      setError(null)
      toast.success('Аренда отменена')
      void qc.invalidateQueries({ queryKey: ['my-chair-leases'] })
      void qc.invalidateQueries({ queryKey: ['usable-chairs'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось отменить аренду')),
  })

  return (
    <main className="page stack">
      <h1>Коворкинг рабочего места</h1>
      <p className="muted">
        Места и кабинеты других салонов. После одобрения мастер закрепляется за местом — добавьте интервал режима «кресло» в расписании.
      </p>
      <div className="segmented" role="radiogroup" aria-label="Фильтр типа">
        <label className={kindFilter === '' ? 'is-active' : ''}>
          <input type="radio" name="marketplace-kind" checked={kindFilter === ''} onChange={() => setKindFilter('')} />
          Все
        </label>
        <label className={kindFilter === 'chair' ? 'is-active' : ''}>
          <input type="radio" name="marketplace-kind" checked={kindFilter === 'chair'} onChange={() => setKindFilter('chair')} />
          Места
        </label>
        <label className={kindFilter === 'cabinet' ? 'is-active' : ''}>
          <input type="radio" name="marketplace-kind" checked={kindFilter === 'cabinet'} onChange={() => setKindFilter('cabinet')} />
          Кабинеты
        </label>
      </div>
      {error && <ErrorBanner error={error} />}
      {checking && <div className="state-box" role="status">Загружаем витрину…</div>}
      {chairs.isError && (
        <div className="stack-sm">
          <ErrorBanner error="Не удалось загрузить витрину коворкинга" />
          <button className="btn btn-secondary" type="button" disabled={chairs.isFetching} onClick={() => void chairs.refetch()}>Повторить</button>
        </div>
      )}
      {chairs.isSuccess && !checking && listed.length === 0 && (
        <EmptyState
          title="Нет доступных предложений"
          text="Пока нет опубликованных предложений от других салонов."
        />
      )}
      {listed.map((c) => {
        const branch = c.branch
        const photo = c.photo_media_ids?.[0] || branch.photo_media_id
        const facilityBits = Object.entries(FACILITY_LABELS)
          .filter(([key]) => branch.facilities?.[key])
          .map(([, label]) => label)
        if (branch.facilities_other) facilityBits.push(branch.facilities_other)
        const cons = branch.consumables
        const consumableBits = Object.entries(CONSUMABLE_LABELS)
          .filter(([k]) => Boolean(cons && (cons as Record<string, unknown>)[k]))
          .map(([, label]) => label)
        if (cons?.custom?.length) consumableBits.push(...cons.custom)
        return (
          <article key={c.id} className="card stack" data-testid="marketplace-chair">
            {photo ? (
              <MediaImage mediaId={photo} token={accessToken} alt={c.name} variant="cover" />
            ) : null}
            <strong>{c.name}</strong>
            <p className="muted">{SPACE_KIND_LABELS[c.space_kind || 'chair']}</p>
            <p className="muted">
              {branch.name}
              {branch.city ? ` · ${branch.city}` : ''}
              {branch.address_line ? `, ${branch.address_line}` : ''}
            </p>
            {c.description && <p>{c.description}</p>}
            {c.rent_note && <p className="muted">{c.rent_note}</p>}
            {facilityBits.length ? <p className="muted">Помещение: {facilityBits.join(', ')}</p> : null}
            {consumableBits.length ? <p className="muted">Расходники: {consumableBits.join(', ')}</p> : null}
            <button className="btn btn-primary" type="button" disabled={request.isPending} onClick={() => { setError(null); setSelected(c.id) }}>Запросить аренду</button>
          </article>
        )
      })}
      {selectedOffer && (
        <section className="card stack" data-testid="lease-request-form">
          <h2>Период аренды</h2>
          <p className="muted">{selectedOffer.name} · время филиала</p>
          <div className="field">
            <label htmlFor="lease-start">Начало</label>
            <input id="lease-start" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="lease-end">Конец</label>
            <input id="lease-end" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
          <button
            className="btn btn-primary"
            type="button"
            data-testid="submit-lease"
            disabled={request.isPending || !start || !end}
            onClick={() => request.mutate(selectedOffer)}
          >
            Отправить запрос
          </button>
        </section>
      )}
      <h2>Мои аренды</h2>
      {leases.isPending && <div className="state-box" role="status">Загружаем аренды…</div>}
      {leases.isError && (
        <div className="stack-sm">
          <ErrorBanner error="Не удалось загрузить ваши аренды" />
          <button className="btn btn-secondary" type="button" disabled={leases.isFetching} onClick={() => void leases.refetch()}>Повторить</button>
        </div>
      )}
      {leases.isSuccess && !leases.data.items?.length && <p className="muted">У вас пока нет аренд.</p>}
      {leases.isSuccess && (leases.data.items ?? []).map((l) => (
        <article key={l.id} className="card stack" data-testid="my-lease">
          <strong>{l.chair?.name || 'Место'}</strong>
          <p>{LEASE_LABELS[l.status] || l.status}</p>
          {l.status === 'active' ? <p className="muted">Вы закреплены за этим местом</p> : null}
          <p className="muted">{new Date(l.starts_at).toLocaleString('ru-RU')} — {new Date(l.ends_at).toLocaleString('ru-RU')}</p>
          {(l.status === 'requested' || l.status === 'active') && (
            <button
              className="btn"
              type="button"
              data-testid="cancel-lease"
              disabled={cancelLease.isPending}
              onClick={() => cancelLease.mutate(l.id)}
            >
              Отменить
            </button>
          )}
        </article>
      ))}
    </main>
  )
}
