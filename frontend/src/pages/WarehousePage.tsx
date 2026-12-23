import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@hookform/resolvers/zod'
import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiRequest, ApiError, API_BASE_URL, apiErrorFromResponse, networkApiError } from '@/shared/api/client'
import { hasSupplierAccess, hasSupplierRepAccess, useAuth } from '@/features/auth/AuthProvider'
import { fetchSuppliers, newIdempotencyKey, receiptPath, type OrgItem } from '@/shared/lib/commerce'
import { MediaImage } from '@/shared/ui/MediaImage'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { Hint } from '@/shared/ui/Hint'
import { toast } from '@/shared/ui/Toast'
import { ManualDyeStockForm } from '@/pages/ManualDyeStockForm'
import { MobileStockOrder, matchesStockSearch } from '@/pages/MobileStockOrder'
import { useMobileLayout } from '@/shared/ui/useMobileLayout'

type Location = { id: string; name: string; kind: string }
type StockItem = {
  product_id: string
  brand: string
  product_name: string
  sku?: string
  volume_label?: string
  available: number
  qty_reserved?: number
  qty_incoming?: number
  status: string
  min_stock: number
  price_minor: number
  photo_media_id?: string | null
}

type Movement = {
  id: string
  kind: string
  qty: number
  reason: string
  product_id: string
  created_at: string
}

type ForecastItem = {
  product_id: string
  product_name: string
  available: number
  min_stock: number
  demand: number
  deficit: number
  explanation: string
}

const productSchema = z.object({
  name: z.string().min(2),
  brand: z.string().optional(),
  sku: z.string().optional(),
  price_rubles: z.coerce.number().min(0),
  min_stock: z.coerce.number().min(0),
  unit: z.string().min(1),
  volume_label: z.string().optional(),
  parent_id: z.string().optional(),
})

const receiptSchema = z.object({
  product_id: z.string().uuid(),
  qty: z.coerce.number().positive(),
  reason: z.string().min(2),
})

const normSchema = z.object({
  service_id: z.string().uuid(),
  product_id: z.string().uuid(),
  qty: z.coerce.number().positive(),
  required: z.boolean(),
})

type NormItem = {
  id: string
  service_id: string
  product_id: string
  qty: number
  required: boolean
}

type MasterService = { id: string; name: string }

export function WarehousePage() {
  const { accessToken, user } = useAuth()
  const supplierMode = hasSupplierAccess(user)
  const repMode = hasSupplierRepAccess(user) && !supplierMode
  const qc = useQueryClient()
  const [error, setError] = useState<unknown>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  const requestedOrg = params.get('organization_id')
  const requestedLocation = params.get('location_id')
  const lastReceipt = useRef<{ payload: string; key: string } | null>(null)
  const [stockQ, setStockQ] = useState('')
  const [stockStatus, setStockStatus] = useState('')
  const [dyeOpen, setDyeOpen] = useState(false)
  const [mobileOrder, setMobileOrder] = useState<string | null>(null)
  const [manualOpen, setManualOpen] = useState(false)
  const compact = useMobileLayout()

  const orgs = useQuery({
    queryKey: ['orgs-mine'],
    queryFn: () => apiRequest<{ items: OrgItem[] }>('/v1/organizations/mine', { token: accessToken }),
    enabled: Boolean(accessToken),
  })
  const eligibleOrgs = orgs.data?.items.filter((item) => {
    if (repMode) return item.organization.type === 'supplier' && item.roles.includes('rep')
    if (supplierMode) return item.organization.type === 'supplier' && item.roles.some((role) => role === 'owner' || role === 'admin')
    return item.organization.type !== 'supplier'
  }) ?? []
  const activeOrg = requestedOrg ? eligibleOrgs.find(item => item.organization.id === requestedOrg) : eligibleOrgs[0]
  const orgId = activeOrg?.organization.id

  const locations = useQuery({
    queryKey: ['commerce-locations', orgId],
    queryFn: () => apiRequest<{ items: Location[] }>(`/v1/commerce/locations?organization_id=${orgId}`, { token: accessToken }),
    enabled: Boolean(accessToken && orgId),
  })

  const locationsList = locations.data?.items ?? []
  const locationId = (requestedLocation ? locationsList.find(l => l.id === requestedLocation) : locationsList[0])?.id ?? ''
  function setLocationId(id: string) {
    if (orgId) setParams({ organization_id: orgId, location_id: id }, { replace: true })
  }

  const products = useQuery({
    queryKey: ['commerce-products', orgId],
    queryFn: () => apiRequest<{ items: Array<{ id: string; name: string; brand: string; parent_id: string | null; volume_label: string; unit: string; category_id?: string | null }> }>(`/v1/commerce/products?organization_id=${orgId}`, { token: accessToken }),
    enabled: Boolean(accessToken && orgId),
  })

  const units = useQuery({
    queryKey: ['commerce-units'],
    queryFn: () => apiRequest<{ items: Array<{ code: string; name: string }> }>('/v1/commerce/units', { token: accessToken }),
    enabled: Boolean(accessToken),
  })

  const masterServices = useQuery({
    queryKey: ['master-services'],
    queryFn: () => apiRequest<{ services: MasterService[] }>('/v1/me/master', { token: accessToken }),
    enabled: Boolean(accessToken && !supplierMode && !repMode),
  })

  const [normServiceId, setNormServiceId] = useState('')

  const norms = useQuery({
    queryKey: ['commerce-norms', orgId, normServiceId],
    queryFn: () => {
      const qs = normServiceId ? `&service_id=${normServiceId}` : ''
      return apiRequest<{ items: NormItem[] }>(`/v1/commerce/norms?organization_id=${orgId}${qs}`, { token: accessToken })
    },
    enabled: Boolean(accessToken && orgId && !supplierMode && !repMode),
  })

  const stock = useQuery({
    queryKey: ['commerce-stock', locationId],
    queryFn: () => apiRequest<{ items: StockItem[] }>(`/v1/commerce/stock?location_id=${locationId}`, { token: accessToken }),
    enabled: Boolean(accessToken && locationId),
  })
  const movements = useQuery({
    queryKey: ['commerce-movements', locationId],
    queryFn: () => apiRequest<{ items: Movement[] }>(`/v1/commerce/stock/movements?location_id=${locationId}`, { token: accessToken }),
    enabled: Boolean(accessToken && locationId && (supplierMode || repMode)),
  })

  const suppliers = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => fetchSuppliers(accessToken),
    enabled: Boolean(accessToken && !supplierMode && !repMode),
  })

  const forecast = useQuery({
    queryKey: ['commerce-forecast', locationId],
    queryFn: () => {
      const from = new Date()
      const to = new Date(from.getTime() + 7 * 24 * 60 * 60 * 1000)
      return apiRequest<{ items: ForecastItem[] }>(
        `/v1/commerce/stock/forecast?location_id=${locationId}&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
        { token: accessToken },
      )
    },
    enabled: Boolean(accessToken && locationId),
  })

  const productForm = useForm<z.infer<typeof productSchema>>({
    resolver: zodResolver(productSchema),
    defaultValues: { unit: 'pcs', price_rubles: 0, min_stock: 5 },
  })
  const receiptForm = useForm<z.infer<typeof receiptSchema>>({ resolver: zodResolver(receiptSchema) })

  const normForm = useForm<z.infer<typeof normSchema>>({
    resolver: zodResolver(normSchema),
    defaultValues: { required: true, qty: 1 },
  })

  const ensureLocation = useMutation({
    mutationFn: async (): Promise<{ id?: string }> => {
      if (!orgId) throw new ApiError('Сначала создайте салон', 'validation_error', 400)
      return apiRequest<{ id?: string }>('/v1/commerce/locations', {
        token: accessToken,
        body: { organization_id: orgId, name: 'Основной склад', kind: supplierMode ? 'supplier' : 'salon' },
      })
    },
    onSuccess: async (res) => {
      setOk('Склад создан')
      toast.success('Склад создан')
      await qc.invalidateQueries({ queryKey: ['commerce-locations'] })
      if (res.id) setLocationId(res.id)
    },
    onError: (e) => setError(e),
  })

  const createProduct = useMutation({
    mutationFn: (v: z.infer<typeof productSchema>) =>
      apiRequest('/v1/commerce/products', {
        token: accessToken,
        body: {
          organization_id: orgId,
          name: v.name,
          brand: v.brand ?? '',
          sku: v.sku ?? '',
          unit: v.unit,
          volume_label: v.volume_label ?? '',
          parent_id: v.parent_id || undefined,
          price_minor: Math.round(v.price_rubles * 100),
          min_stock: v.min_stock,
          published: true,
        },
      }),
    onSuccess: async () => {
      setOk('Товар создан')
      toast.success('Товар создан')
      productForm.reset({ name: '', brand: '', sku: '', unit: 'pcs', volume_label: '', parent_id: '', price_rubles: 0, min_stock: 5 })
      await qc.invalidateQueries({ queryKey: ['commerce-products'] })
    },
    onError: (e) => setError(e),
  })

  const receipt = useMutation({
    mutationFn: (v: z.infer<typeof receiptSchema>) => {
      const payload = JSON.stringify([locationId, v.product_id, v.qty, v.reason])
      if (lastReceipt.current?.payload !== payload) {
        lastReceipt.current = { payload, key: newIdempotencyKey() }
      }
      return apiRequest('/v1/commerce/stock/movements', {
        token: accessToken,
        idempotencyKey: lastReceipt.current.key,
        body: { location_id: locationId, product_id: v.product_id, kind: 'receipt', qty: v.qty, reason: v.reason },
      })
    },
    onSuccess: async () => {
      lastReceipt.current = null
      setOk('Приёмка записана, остаток обновлён')
      toast.success('Приёмка записана')
      receiptForm.reset()
      await qc.invalidateQueries({ queryKey: ['commerce-stock'] })
      await qc.invalidateQueries({ queryKey: ['commerce-movements'] })
    },
    onError: (e) => setError(e),
  })

  const createNorm = useMutation({
    mutationFn: (v: z.infer<typeof normSchema>) =>
      apiRequest('/v1/commerce/norms', {
        token: accessToken,
        body: {
          organization_id: orgId,
          service_id: v.service_id,
          product_id: v.product_id,
          qty: v.qty,
          required: v.required,
        },
      }),
    onSuccess: async () => {
      setOk('Норма расхода сохранена')
      toast.success('Норма расхода сохранена')
      normForm.reset({ required: true, qty: 1 })
      await qc.invalidateQueries({ queryKey: ['commerce-norms'] })
    },
    onError: (e) => setError(e),
  })


  const [csvText, setCsvText] = useState('sku,brand,name,unit,price_rubles,min_stock,qty_on_hand\n')
  const [importJobId, setImportJobId] = useState<string | null>(null)
  const [importReport, setImportReport] = useState<string | null>(null)

  const validateImport = useMutation({
    mutationFn: async () => {
      let res: Response
      try {
        res = await fetch(`${API_BASE_URL}/v1/commerce/imports/products/validate?organization_id=${orgId}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'text/csv',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: csvText,
        })
      } catch (cause) {
        throw networkApiError(cause)
      }
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw apiErrorFromResponse(data, res.status)
      }
      return data as { id: string; status: string; report: { errors?: unknown[]; preview?: unknown[]; row_count?: number } }
    },
    onSuccess: (data) => {
      setImportJobId(data.id)
      setImportReport(JSON.stringify(data.report, null, 2))
      setOk(`Импорт проверен (${data.report.row_count ?? 0} строк). Подтвердите применение.`)
      setError(null)
    },
    onError: (e) => setError(e),
  })

  const applyImport = useMutation({
    mutationFn: () => {
      if (!importJobId) throw new ApiError('Сначала проверьте файл', 'validation_error', 400)
      const qs = activeLoc ? `?location_id=${activeLoc}` : ''
      return apiRequest(`/v1/commerce/imports/${importJobId}/apply${qs}`, {
        method: 'POST',
        token: accessToken,
        body: activeLoc ? { location_id: activeLoc } : {},
      })
    },
    onSuccess: async () => {
      setOk('Импорт применён транзакционно')
      toast.success('Импорт применён')
      setImportJobId(null)
      await qc.invalidateQueries({ queryKey: ['commerce-products'] })
      await qc.invalidateQueries({ queryKey: ['commerce-stock'] })
    },
    onError: (e) => setError(e),
  })

  if (orgs.isLoading) return <div className="page"><div className="skeleton skeleton-card" aria-busy="true" /></div>
  if (orgs.isError) return <main className="page"><ErrorBanner error={orgs.error} /></main>
  if (requestedOrg && !orgId) return <main className="page stack">
    <p role="alert">Склад этой организации недоступен.</p>
    <Link className="btn btn-secondary" to="/warehouse" replace>К доступным складам</Link>
  </main>
  if (!orgId && (supplierMode || repMode)) return <main className="page"><EmptyState title="Поставщик не назначен" /></main>
  if (!orgId) {
    return (
      <main className="page">
        <EmptyState title="Сначала создайте салон" text="Склад откроется после онбординга салона." action={<Link className="btn btn-primary" to="/master">Моя страница</Link>} />
      </main>
    )
  }

  const activeLoc = locationId
  const canOrder = Boolean(activeLoc && !supplierMode && !repMode
    && activeOrg?.roles?.some((role) => ['owner', 'admin', 'master'].includes(role)))

  if (mobileOrder !== null && canOrder) {
    return <MobileStockOrder token={accessToken} orgId={orgId} locationId={activeLoc}
      buyerName={activeOrg?.organization.name ?? 'Текущая организация'} branches={activeOrg?.branches ?? []}
      locationName={locations.data?.items.find((item) => item.id === activeLoc)?.name ?? 'Выбранный склад'}
      suppliers={suppliers.data ?? []} initialSearch={mobileOrder} onBack={() => {
        setMobileOrder(null)
        requestAnimationFrame(() => document.getElementById('warehouse-stock')?.scrollIntoView({ block: 'start' }))
      }} />
  }

  return (
    <main className="page stack saloni-warehouse">
      <div className="row between saloni-warehouse-title">
        <h1>Склад</h1>
        <Hint id="supplier-warehouse" title="Остатки">Остатки, резерв и статусы товаров. Представитель видит доступность для визитов.</Hint>
        {(supplierMode || repMode) && <Link className="btn btn-secondary" to={supplierMode ? '/supplier' : '/rep'}>{repMode ? 'Доставки и маршрут' : 'Панель'}</Link>}
      </div>
      <p className="muted saloni-warehouse-title">
        {repMode
          ? 'Остатки склада поставщика, ручная корректировка и связь с доставками.'
          : 'Остатки, резерв и движения по складу.'}
      </p>
      <ErrorBanner error={error} fallbackTitle="Не удалось выполнить операцию склада" />
      {ok && <p className="muted" role="status">{ok}</p>}

      <section className="card stack saloni-warehouse-location">
        <h2>Место хранения</h2>
        {locations.isLoading && <div className="skeleton skeleton-line" aria-label="Загрузка складов" aria-busy="true" />}
        {eligibleOrgs.length > 1 && (
          <label className="field">Организация
            <select value={orgId} onChange={event => setParams({ organization_id: event.target.value })}>
              {eligibleOrgs.map(item => <option key={item.organization.id} value={item.organization.id}>{item.organization.name}</option>)}
            </select>
          </label>
        )}
        {locations.isError && <ErrorBanner error={locations.error} fallbackTitle="Не удалось загрузить склады" />}
        {locations.data && locations.data.items.length === 0 && repMode && <p>Поставщик ещё не создал склад.</p>}
        {locations.data && locations.data.items.length === 0 && !repMode && (
          <button className="btn btn-primary" type="button" disabled={ensureLocation.isPending} onClick={() => ensureLocation.mutate()}>
            Создать основной склад
          </button>
        )}
        {locations.data && locations.data.items.length > 0 && (
          <div className="field">
            <label htmlFor="loc">{compact && !supplierMode && !repMode ? 'Филиал / склад' : 'Склад'}</label>
            <select
              id="loc"
              value={activeLoc}
              onChange={(e) => setLocationId(e.target.value)}
            >
              {!activeLoc && <option value="" disabled>Выберите доступный склад</option>}
              {locations.data.items.map((l) => (
                <option key={l.id} value={l.id}>{l.name}{compact ? '' : ` (${l.kind})`}</option>
              ))}
            </select>
          </div>
        )}
        {canOrder && <Link className="btn btn-secondary" to={receiptPath(orgId, activeLoc)}>На приёмке</Link>}
      </section>

      {!supplierMode && !repMode && (
      <section className="card stack">
        <h2>Новый товар</h2>
        <form className="stack" onSubmit={productForm.handleSubmit((v) => createProduct.mutate(v))}>
          <div className="field"><label>Название</label><input {...productForm.register('name')} /></div>
          <div className="field"><label>Бренд</label><input {...productForm.register('brand')} /></div>
          <div className="field"><label>Артикул</label><input {...productForm.register('sku')} /></div>
          <div className="field">
            <label>Ед. изм.</label>
            {units.data && units.data.items.length > 0 ? (
              <select {...productForm.register('unit')}>
                {units.data.items.map((u) => (
                  <option key={u.code} value={u.code}>{u.name} ({u.code})</option>
                ))}
              </select>
            ) : (
              <input {...productForm.register('unit')} />
            )}
          </div>
          <div className="field"><label>Объём / вариант</label><input {...productForm.register('volume_label')} placeholder="100 мл" /></div>
          <div className="field">
            <label>Вариант от товара (опционально)</label>
            <select {...productForm.register('parent_id')}>
              <option value="">Корневой товар</option>
              {products.data?.items.filter((p) => !p.parent_id).map((p) => (
                <option key={p.id} value={p.id}>{p.brand} {p.name}{p.volume_label ? ` · ${p.volume_label}` : ''}</option>
              ))}
            </select>
          </div>
          <div className="field"><label>Цена, ₽</label><input type="number" {...productForm.register('price_rubles')} /></div>
          <div className="field"><label>Мин. остаток</label><input type="number" {...productForm.register('min_stock')} /></div>
          <button className="btn btn-primary btn-block" type="submit" disabled={createProduct.isPending}>Создать товар</button>
        </form>
      </section>
      )}

      {!supplierMode && !repMode && (
      <section className="card stack">
        <h2>Нормы расхода</h2>
        <p className="muted">Списание со склада при завершении записи (по нормам услуги).</p>
        <div className="field">
          <label>Фильтр по услуге</label>
          <select value={normServiceId} onChange={(e) => setNormServiceId(e.target.value)}>
            <option value="">Все услуги</option>
            {masterServices.data?.services.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <form className="stack" onSubmit={normForm.handleSubmit((v) => createNorm.mutate(v))}>
          <div className="field">
            <label>Услуга</label>
            <select {...normForm.register('service_id')}>
              <option value="">Выберите</option>
              {masterServices.data?.services.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Товар</label>
            <select {...normForm.register('product_id')}>
              <option value="">Выберите</option>
              {products.data?.items.map((p) => (
                <option key={p.id} value={p.id}>{p.brand} {p.name}</option>
              ))}
            </select>
          </div>
          <div className="field"><label>Количество</label><input type="number" step="0.001" {...normForm.register('qty')} /></div>
          <label className="row"><input type="checkbox" {...normForm.register('required')} /> Обязательная норма</label>
          <button className="btn btn-primary btn-block" type="submit" disabled={createNorm.isPending}>Сохранить норму</button>
        </form>
        <div className="list">
          {norms.data?.items.map((n) => {
            const svc = masterServices.data?.services.find((s) => s.id === n.service_id)
            const prod = products.data?.items.find((p) => p.id === n.product_id)
            return (
              <article key={n.id} className="list-item">
                <strong>{svc?.name ?? n.service_id}</strong>
                <p>{prod ? `${prod.brand} ${prod.name}` : n.product_id} · {n.qty} {n.required ? '(обяз.)' : '(опц.)'}</p>
              </article>
            )
          })}
        </div>
      </section>
      )}

      {activeLoc && (
        <section className="card stack" data-testid="warehouse-manual-ops">
          <div className="row between">
            {repMode ? <button className="btn btn-secondary" type="button" aria-expanded={manualOpen}
              onClick={() => setManualOpen(!manualOpen)}>{manualOpen ? 'Свернуть приёмку' : 'Внести поступление'}</button>
              : <h2>Приёмка (начальный / пополнение)</h2>}
            {!repMode && (
              <button className="btn btn-secondary btn-compact" type="button" data-testid="warehouse-dye-open" onClick={() => setDyeOpen(true)}>
                Красители по бренду
              </button>
            )}
          </div>
          {(!repMode || manualOpen) && <form className="stack" onSubmit={receiptForm.handleSubmit((v) => {
            setLocationId(activeLoc)
            receipt.mutate(v)
          })}>
            <div className="field">
              <label>Товар</label>
              <select {...receiptForm.register('product_id')}>
                <option value="">Выберите</option>
                {products.data?.items.map((p) => (
                  <option key={p.id} value={p.id}>{p.brand} {p.name}</option>
                ))}
              </select>
            </div>
            <div className="field"><label>Количество</label><input type="number" step="0.001" {...receiptForm.register('qty')} /></div>
            <div className="field"><label>Причина</label><input {...receiptForm.register('reason')} placeholder="Начальная приёмка" /></div>
            <button className="btn btn-primary btn-block" type="submit" disabled={receipt.isPending || !activeLoc}>Принять на склад</button>
          </form>}
          {!repMode && orgId && (
            <ManualDyeStockForm
              open={dyeOpen}
              onClose={() => setDyeOpen(false)}
              token={accessToken}
              organizationId={orgId}
              mode="warehouse"
              locationId={activeLoc}
              products={products.data?.items}
            />
          )}
        </section>
      )}

      <section className="card stack saloni-warehouse-stock" id="warehouse-stock">
        <h2>Остатки</h2>
        {canOrder && <button className="btn btn-primary" type="button" onClick={() => setMobileOrder(stockQ)}>Новый заказ</button>}
        <div className="row">
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="warehouse-search">Поиск</label>
            <input id="warehouse-search" type="search" value={stockQ} onChange={(e) => setStockQ(e.target.value)} placeholder="Артикул, оттенок или название" />
          </div>
          <div className="field">
            <label htmlFor="warehouse-stock-filter">Статус</label>
            <select id="warehouse-stock-filter" value={stockStatus} onChange={(e) => setStockStatus(e.target.value)}>
              <option value="">Все</option>
              <option value="sufficient">Достаточный запас</option>
              <option value="low">Мало в наличии</option>
              <option value="critical">Критично</option>
              <option value="out">Нет в наличии</option>
            </select>
          </div>
        </div>
        {locations.isSuccess && !activeLoc && locationsList.length > 0 && <EmptyState title="Выберите доступный склад" />}
        {locations.isSuccess && !activeLoc && !locationsList.length && !repMode && <EmptyState title="Создайте склад для учёта остатков" />}
        {stock.isError && <ErrorBanner error={stock.error} fallbackTitle="Не удалось загрузить остатки" />}
        {stock.isLoading && <div className="skeleton skeleton-card" aria-busy="true" />}
        {stock.data && stock.data.items.length === 0 && <EmptyState title="Остатков нет" text="Выполните приёмку, чтобы увидеть позиции." />}
        <div className="product-grid">
          {stock.data?.items
            .filter((s) => {
              if (!matchesStockSearch(stockQ, s.brand, s.product_name, s.sku, s.volume_label)) return false
              if (stockStatus === 'sufficient') return s.status === 'sufficient'
              if (stockStatus === 'low') return s.status === 'low' || s.status === 'critical'
              if (stockStatus && s.status !== stockStatus) return false
              return true
            })
            .map((s) => {
              const simple = repMode
                ? s.status === 'out' ? 'Нет в наличии' : (s.status === 'low' || s.status === 'critical') ? 'Низкий запас' : 'Достаточный запас'
                : s.status === 'out' ? 'Нет в наличии' : s.status === 'critical' ? 'Критично' : s.status === 'low' ? 'Низкий запас' : 'В норме'
              return (
                <article key={s.product_id} className="product-card">
                  <div className="media-frame media-frame--product">
                    <MediaImage mediaId={s.photo_media_id} token={accessToken} alt={s.product_name} fallback={(s.brand || s.product_name).slice(0, 2).toUpperCase()} />
                  </div>
                  <strong>{s.product_name}</strong>
                  <p className="muted">{[s.brand, s.sku].filter(Boolean).join(' · ')}</p>
                  <span className={`badge ${s.status === 'out' || s.status === 'critical' ? 'badge-danger' : s.status === 'low' ? 'badge-warning' : 'badge-success'}`}>{simple}</span>
                  <p>
                    доступно {s.available}
                    {(supplierMode || repMode) ? ` · резерв ${s.qty_reserved ?? 0}` : ''}
                    {(supplierMode || repMode) && s.qty_incoming ? ` · в пути ${s.qty_incoming}` : ''}
                  </p>
                  {canOrder && (s.status === 'low' || s.status === 'critical' || s.status === 'out') && (
                    <button className="btn btn-secondary" type="button" onClick={() => setMobileOrder(s.sku || s.product_name)}>Пополнить</button>
                  )}
                </article>
              )
            })}
        </div>
      </section>

      {(supplierMode || repMode) && (
        <section className="card stack">
          <h2>Движения</h2>
          {(movements.data?.items ?? []).length === 0 && <p className="muted">Пока нет движений</p>}
          <div className="list">
            {(movements.data?.items ?? []).map((m) => (
              <article key={m.id} className="list-item">
                <strong>{m.kind === 'receipt' ? 'Приход' : m.kind === 'reserve' ? 'Резерв' : m.kind === 'adjust' ? 'Корректировка' : m.kind}</strong>
                <p>{m.qty} · {m.reason || 'без комментария'} · {new Date(m.created_at).toLocaleString('ru-RU')}</p>
              </article>
            ))}
          </div>
        </section>
      )}

      {activeLoc && !supplierMode && !repMode && (
        <section className="card stack">
          <h2>Прогноз дефицита (7 дней)</h2>
          <p className="muted">deficit = max(0, demand + min_stock − available). demand = Σ норм расхода по confirmed/in_progress записям org (если BOOKING_URL настроен).</p>
          {forecast.isLoading && <div className="skeleton skeleton-line" aria-busy="true" />}
          {forecast.data && forecast.data.items.length === 0 && <EmptyState title="Нет позиций для прогноза" />}
          <div className="list">
            {forecast.data?.items.filter((f) => f.deficit > 0).map((f) => (
              <article key={f.product_id} className="list-item">
                <strong>{f.product_name}</strong>
                <p>дефицит {f.deficit} · доступно {f.available} · мин. {f.min_stock}</p>
                <p className="muted">{f.explanation}</p>
              </article>
            ))}
          </div>
        </section>
      )}

      {!supplierMode && !repMode && (
      <section className="card stack">
        <h2>Импорт товаров (CSV)</h2>
        <p className="muted">Шаблон: sku,brand,name,unit,price_rubles,min_stock. Повтор с тем же checksum не применяется повторно.</p>
        <div className="field">
          <label>CSV</label>
          <textarea rows={6} value={csvText} onChange={(e) => setCsvText(e.target.value)} />
        </div>
        <div className="row">
          <button className="btn btn-secondary" type="button" disabled={validateImport.isPending} onClick={() => validateImport.mutate()}>
            Проверить
          </button>
          <button className="btn btn-primary" type="button" disabled={!importJobId || applyImport.isPending} onClick={() => applyImport.mutate()}>
            Применить
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => {
              void (async () => {
                const res = await fetch(`${API_BASE_URL}/v1/commerce/imports/products/template`, {
                  headers: {
                    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
                  },
                })
                const text = await res.text()
                setCsvText(text)
              })()
            }}
          >
            Подставить шаблон
          </button>
        </div>
        {importReport && (
          <div className="table-wrap import-report">
            <pre>{importReport}</pre>
          </div>
        )}
      </section>
      )}
    </main>
  )
}
