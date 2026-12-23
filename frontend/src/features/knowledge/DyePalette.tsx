import { useLayoutEffect, useMemo, useRef } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { MediaImage } from '@/shared/ui/MediaImage'
import { groupPalette, type Shade } from './palette'
import { knowledgeApiQuery, type KnowledgeFilters, type KnowledgeListResponse, type KnowledgeArticle } from './types'
import './palette.css'

export function ShadeImage({ shade, token, tube = false }: { shade: Shade; token: string | null; tube?: boolean }) {
  // EPICA's imported media contains both the package and the manufacturer's colour sample.
  // Never extrapolate a shade from a number or crop other brands' product photos.
  const epica = shade.article.brand?.toLowerCase() === 'epica professional' &&
    ['COLORSHADE', 'COLORDREAM', 'COLORSOLUTION'].includes(shade.series)
  return (
    <div className={`kb-sample ${epica ? tube ? 'kb-sample--tube' : 'kb-sample--strand' : ''}`}>
      <MediaImage mediaId={shade.article.cover_media_id} token={token}
        alt={tube ? shade.series : shade.article.title} fallback={tube ? shade.series.slice(0, 2) : '—'} />
    </div>
  )
}

async function loadPalette(filters: KnowledgeFilters, token: string | null, signal: AbortSignal) {
  const items: KnowledgeArticle[] = []
  let offset = 0
  // The card grid is grouped across pages, never just the first 12 article results.
  for (;;) {
    const query = knowledgeApiQuery(filters, { limit: 500, offset, sort: 'new' })
    const page = await apiRequest<KnowledgeListResponse>(`/v1/knowledge${query}&palette=1`, { token, signal })
    const scanned = page.scanned ?? page.items.length
    if (!scanned || page.offset !== offset) break
    items.push(...page.items)
    offset += scanned
    if (offset >= page.total) break
  }
  return items
}

export function DyePalette({ filters, token }: { filters: KnowledgeFilters; token: string | null }) {
  const { search } = useLocation()
  const [params, setParams] = useSearchParams()
  // The next select can fire before React Router commits the previous change.
  const pending = useRef(params)
  useLayoutEffect(() => { pending.current = params }, [params])
  const direction = params.get('tone') ?? ''
  const order = params.get('tone_sort') ?? ''
  const select = (name: string, value: string) => {
    const next = new URLSearchParams(pending.current)
    if (value) next.set(name, value)
    else next.delete(name)
    pending.current = next
    setParams(next, { replace: true })
  }
  const query = useQuery({
    queryKey: ['knowledge-palette', filters],
    queryFn: ({ signal }) => loadPalette(filters, token, signal),
    staleTime: 60_000,
    enabled: Boolean(token),
  })
  const { lines, directions } = useMemo(() => groupPalette(query.data ?? [], direction, order), [query.data, direction, order])

  if (query.isError) return <ErrorBanner error={query.error} fallbackTitle="Не удалось загрузить палитру" />
  if (query.isLoading) return <div className="skeleton skeleton-card" aria-label="Загрузка палитры" aria-busy="true" />
  if (!directions.length) return null

  return (
    <section className="card kb-palette" aria-label="Палитра красителей">
      <div className="kb-palette-fields">
        <label>Фильтр по цвету
          <select value={direction} onChange={(e) => select('tone', e.target.value)}>
            <option value="">Все оттенки</option>
            {directions.map((d) => <option key={d}>{d}</option>)}
          </select>
        </label>
        <label>Сортировка
          <select value={order} onChange={(e) => select('tone_sort', e.target.value)}>
            <option value="">По группам</option>
            <option value="asc">Тон ↑</option>
            <option value="desc">Тон ↓</option>
            <option value="name">А – Я</option>
          </select>
        </label>
      </div>
      {lines.length === 0 && <button className="btn btn-ghost" onClick={() => select('tone', '')}>Все оттенки</button>}
      {lines.map((line, i) => {
        const first = line.tones[0].shades[0]
        return (
          <details className="kb-line" key={line.key + direction} open={i === 0 || Boolean(direction || filters.q)}>
            <summary>
              <ShadeImage shade={first} token={token} tube />
              <span>
                <span className="muted">{line.brand}</span>
                <strong>{line.series}</strong>
                <span>{first.article.category.split(' / ').at(-1)}</span>
                <span className="kb-line-count">Оттенков · {line.count}</span>
              </span>
            </summary>
            {line.tones.map(({ name, shades }, index) => (
              <details className="kb-direction" key={name} open={index === 0 || Boolean(direction) || line.count <= 8}>
                <summary><span>{name}</span><span className="muted">{shades.length}</span></summary>
                <div className="kb-shades">
                  {shades.map((shade) => (
                    <Link key={shade.article.id} to={`/knowledge/${shade.article.id}`} state={{ knowledgeSearch: search }}
                      aria-label={shade.article.title} className="kb-shade">
                      <ShadeImage shade={shade} token={token} />
                      <span>{shade.code}</span>
                    </Link>
                  ))}
                </div>
              </details>
            ))}
          </details>
        )
      })}
    </section>
  )
}
