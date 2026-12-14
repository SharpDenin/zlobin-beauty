import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { useSupplierOrg, type CommerceProduct } from '@/shared/lib/commerce'
import { unitLabel } from '@/shared/lib/labels'
import { formatMoney } from '@/shared/lib/money'
import { productStateLabel, statusBadgeClass } from '@/shared/lib/status'
import { MediaImage } from '@/shared/ui/MediaImage'
import { Hint } from '@/shared/ui/Hint'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Drawer } from '@/shared/ui/Drawer'
import { SearchField } from '@/shared/ui/SearchField'
import { productAudienceLabel } from '@/pages/knowledge-helpers'
import { supplierHasActiveFilters, supplierProductMatches } from '@/pages/supplier-helpers'
import './commercial-role.css'

function useCompact() {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : true,
  )
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    const onChange = () => setCompact(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return compact
}

export function SupplierProductsPage() {
  const { accessToken } = useAuth()
  const { supplierOrgId, supplierOrg, orgs } = useSupplierOrg()
  const compact = useCompact()
  const [search, setSearch] = useState('')
  const [audience, setAudience] = useState('')
  const [category, setCategory] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)

  const products = useQuery({
    queryKey: ['commerce-products', supplierOrgId],
    queryFn: () =>
      apiRequest<{ items: CommerceProduct[] }>(
        `/v1/commerce/products?organization_id=${supplierOrgId}`,
        { token: accessToken },
      ),
    enabled: Boolean(accessToken && supplierOrgId),
  })
  const categoryList = useQuery({
    queryKey: ['commerce-product-categories'],
    queryFn: () => apiRequest<{ items: Array<{ id: string; name: string }> }>('/v1/commerce/product-categories', { token: accessToken }),
    enabled: Boolean(accessToken),
  })

  const items = products.data?.items ?? []
  const categories = categoryList.data?.items ?? []
  const categoryNameById = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories],
  )
  const filtered = useMemo(
    () => items.filter((p) => supplierProductMatches(
      { ...p, category: categoryNameById.get(p.category_id ?? '') ?? p.category },
      { q: search.trim().toLowerCase(), audience, category },
    )),
    [items, search, audience, category, categoryNameById],
  )
  const activeFilters = supplierHasActiveFilters(search, audience, category)
  const resetFilters = () => { setAudience(''); setCategory(''); setSearch('') }

  const filterFields = (
    <>
      <label className="field">
        <span>Аудитория</span>
        <select value={audience} onChange={(e) => setAudience(e.target.value)} aria-label="Аудитория">
          <option value="">Все</option>
          <option value="all">Для домашнего ухода</option>
          <option value="professional_only">Только для салонов</option>
        </select>
      </label>
      <label className="field">
        <span>Категория</span>
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Категория">
          <option value="">Все категории</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <ErrorBanner error={categoryList.error} fallbackTitle="Не удалось загрузить категории" />
    </>
  )

  if (orgs.isLoading) {
    return <main className="page"><div className="skeleton skeleton-card" aria-busy="true" /></main>
  }

  if (orgs.isError && !supplierOrgId) {
    return <main className="page"><ErrorBanner error={orgs.error} fallbackTitle="Не удалось загрузить организацию" /></main>
  }

  if (!supplierOrgId) {
    return (
      <main className="page">
        <EmptyState
          title="Сначала создайте поставщика"
          text="После этого вы сможете добавить товары в каталог."
          action={<Link className="btn btn-primary" to="/">Настроить профиль поставщика</Link>}
        />
      </main>
    )
  }

  return (
    <main className="page stack supplier-catalog commercial-workspace">
      <header className="row between">
        <div className="stack-sm">
          <p className="eyebrow">{supplierOrg?.organization.name}</p>
          <h1>Каталог товаров</h1>
        </div>
        <div className="row">
          <Link className="btn btn-secondary" to="/warehouse">Остатки</Link>
          <Link className="btn btn-primary" to="/supplier/products/new">Добавить товар</Link>
        </div>
      </header>

      <section className="card stack" aria-label="Поиск и фильтры каталога">
        <div className="shop-search">
          <SearchField value={search} onChange={setSearch} label="Поиск товаров" placeholder="Название, бренд или артикул" clearable />
        </div>
        {compact ? (
          <div className="row">
            <button className="btn btn-secondary" type="button" onClick={() => setFiltersOpen(true)}>
              Фильтры{audience || category ? ' · выбраны' : ''}
            </button>
            <Hint id="product-audience" title="Аудитория товара">Для домашнего ухода — клиенты и мастера. Только для салонов — профессионалы.</Hint>
          </div>
        ) : (
          <div className="commercial-catalog-filters">{filterFields}</div>
        )}
      </section>
      {compact && <Drawer open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Фильтры">
        <div className="shop-filters shop-filters--drawer">{filterFields}</div>
        <div className="row">
          <button className="btn btn-secondary" type="button" onClick={resetFilters}>Сбросить</button>
          <button className="btn btn-primary" type="button" onClick={() => setFiltersOpen(false)}>Готово</button>
        </div>
      </Drawer>}

      {products.isLoading && (
        <div className="commercial-catalog-grid" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton skeleton-card" />)}
        </div>
      )}
      {products.isError && <ErrorBanner error={products.error} fallbackTitle="Не удалось загрузить товары" />}
      {products.data && !products.isError && filtered.length === 0 && (
        <EmptyState
          title={activeFilters ? 'Нет товаров по фильтрам' : 'Товаров пока нет'}
          text={activeFilters ? 'Сбросьте фильтры или измените запрос.' : 'Добавьте первый товар для салонов и домашнего ухода.'}
          action={
            activeFilters ? (
              <button className="btn btn-secondary" type="button" onClick={resetFilters}>
                Сбросить фильтры
              </button>
            ) : undefined
          }
        />
      )}

      <div className="commercial-catalog-grid">
        {filtered.map((p) => {
          const state = p.published === false ? 'draft' : p.for_sale === false ? 'not_for_sale' : 'for_sale'
          return (
            <Link key={p.id} to={`/supplier/products/${p.id}`} className="product-card shop-product-card">
              <div className="media-frame media-frame--product commercial-catalog-image">
                <MediaImage mediaId={p.photo_media_id} token={accessToken} alt="" fallback={(p.brand || p.name).slice(0, 2).toUpperCase()} />
              </div>
              <div className="stack-sm commercial-work-copy">
                <strong>{p.name}</strong>
                <p className="muted shop-product-meta">
                  {[p.brand, p.sku, categoryNameById.get(p.category_id ?? '') ?? p.category, p.volume_label || unitLabel(p.unit)].filter(Boolean).join(' · ')}
                </p>
                <div className="row commercial-catalog-tags">
                  <span className="badge badge-default">{productAudienceLabel(p.audience)}</span>
                  <span className={`badge ${statusBadgeClass(state)}`}>{productStateLabel(state)}</span>
                </div>
                <strong className="shop-price">{formatMoney(p.price_minor)}</strong>
              </div>
            </Link>
          )
        })}
      </div>
    </main>
  )
}
