import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { apiRequest } from '@/shared/api/client'
import { formatUserError } from '@/shared/lib/app-error'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { toast } from '@/shared/ui/Toast'
import { useAuth } from '@/features/auth/AuthProvider'
import { datetimeLocalToIso } from '@/shared/lib/time'
import { useCabinet } from '@/shared/lib/cabinet'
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
  const { accessToken } = useAuth()
  const cabinet = useCabinet()
  const ownOrgIds = new Set(cabinet.orgs.map((o) => o.organization.id))
  const qc = useQueryClient()
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<'' | SpaceKind>('')
  const [error, setError] = useState<string | null>(null)
  const tz = 'Asia/Krasnoyarsk'

  const chairs = useQuery({
    queryKey: ['chair-marketplace', kindFilter],
    queryFn: () =>
      apiRequest<{ items: SalonChair[] }>(
        `/v1/chairs/marketplace${kindFilter ? `?space_kind=${kindFilter}` : ''}`,
        { token: accessToken },
      ),
    enabled: Boolean(accessToken),
  })
  const leases = useQuery({
    queryKey: ['my-chair-leases'],
    queryFn: () => apiRequest<{ items: ChairLease[] }>('/v1/me/chair-leases', { token: accessToken }),
    enabled: Boolean(accessToken),
  })

  const listed = (chairs.data?.items ?? []).filter((c) => !ownOrgIds.has(c.organization_id))
  const branchIds = useMemo(() => [...new Set(listed.map((c) => c.branch_id))], [listed])

  const branches = useQuery({
    queryKey: ['marketplace-branches', branchIds.join(',')],
    queryFn: async () => {
      const entries = await Promise.all(
        branchIds.map(async (id) => {
          try {
            const b = await apiRequest<BranchInfo>(`/v1/branches/${id}`, { token: accessToken })
            return [id, b] as const
          } catch {
            return [id, null] as const
          }
        }),
      )
      return Object.fromEntries(entries) as Record<string, BranchInfo | null>
    },
    enabled: Boolean(accessToken && branchIds.length),
  })

  const request = useMutation({
    mutationFn: () => apiRequest(`/v1/chairs/${selected}/leases`, {
      method: 'POST',
      token: accessToken,
      body: { starts_at: datetimeLocalToIso(start, tz), ends_at: datetimeLocalToIso(end, tz) },
    }),
    onSuccess: () => {
      setError(null)
      setSelected(null)
      toast.success('Запрос аренды отправлен')
      void qc.invalidateQueries({ queryKey: ['my-chair-leases'] })
    },
    onError: (e) => setError(formatUserError(e, 'Не удалось отправить запрос')),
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
          <input type="radio" checked={kindFilter === ''} onChange={() => setKindFilter('')} />
          Все
        </label>
        <label className={kindFilter === 'chair' ? 'is-active' : ''}>
          <input type="radio" checked={kindFilter === 'chair'} onChange={() => setKindFilter('chair')} />
          Места
        </label>
        <label className={kindFilter === 'cabinet' ? 'is-active' : ''}>
          <input type="radio" checked={kindFilter === 'cabinet'} onChange={() => setKindFilter('cabinet')} />
          Кабинеты
        </label>
      </div>
      {error && <ErrorBanner error={error} />}
      {!chairs.isLoading && listed.length === 0 && (
        <EmptyState
          title="Нет доступных предложений"
          text="Сейчас в витрине нет чужих мест. Свои публикует владелец в настройках салона после заполнения коворкинга филиала."
        />
      )}
      {listed.map((c) => {
        const branch = branches.data?.[c.branch_id]
        const facilityBits = Object.entries(branch?.facilities ?? {})
          .filter(([, on]) => on)
          .map(([k]) => FACILITY_LABELS[k] || k)
        if (branch?.facilities_other) facilityBits.push(branch.facilities_other)
        const cons = branch?.consumables
        const consumableBits = Object.entries(CONSUMABLE_LABELS)
          .filter(([k]) => Boolean(cons && (cons as Record<string, unknown>)[k]))
          .map(([, label]) => label)
        if (cons?.custom?.length) consumableBits.push(...cons.custom)
        return (
          <article key={c.id} className="card stack" data-testid="marketplace-chair">
            {c.photo_media_ids?.[0] ? (
              <MediaImage mediaId={c.photo_media_ids[0]} token={accessToken} alt={c.name} variant="cover" />
            ) : null}
            <strong>{c.name}</strong>
            <p className="muted">{SPACE_KIND_LABELS[c.space_kind || 'chair']}</p>
            {branch ? (
              <p className="muted">
                {branch.name}
                {branch.city ? ` · ${branch.city}` : ''}
                {branch.address_line ? `, ${branch.address_line}` : ''}
              </p>
            ) : null}
            {c.description && <p>{c.description}</p>}
            {c.rent_note && <p className="muted">{c.rent_note}</p>}
            {facilityBits.length ? <p className="muted">Помещение: {facilityBits.join(', ')}</p> : null}
            {consumableBits.length ? <p className="muted">Расходники: {consumableBits.join(', ')}</p> : null}
            <button className="btn btn-primary" type="button" onClick={() => setSelected(c.id)}>Запросить аренду</button>
          </article>
        )
      })}
      {selected && (
        <section className="card stack" data-testid="lease-request-form">
          <h2>Период аренды</h2>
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
            onClick={() => request.mutate()}
          >
            Отправить запрос
          </button>
        </section>
      )}
      <h2>Мои аренды</h2>
      {(leases.data?.items ?? []).map((l) => (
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
