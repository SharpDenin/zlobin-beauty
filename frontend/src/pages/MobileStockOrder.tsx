import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { userError } from '@/shared/lib/app-error'
import { fetchPickupBranches, PAYMENT_METHOD_OPTIONS, paymentMethodLabel, type BranchCard, type CommerceProduct, type SupplierCard, type SupplierOrder } from '@/shared/lib/commerce'
import { resolveServiceTimezone } from '@/shared/lib/service-timezone'
import { supplierOrderLabel } from '@/shared/lib/status'
import { datetimeLocalToIso, formatLocalInTimezone, ymdInTimezone } from '@/shared/lib/time'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { inventoryPath, newIdempotencyKey } from '@/shared/lib/commerce'
import { unitLabel } from '@/shared/lib/labels'
import type { DirectOrderItem, OrderLine, SupplierBatch } from './direct-order'

export function matchesStockSearch(query: string, ...fields: Array<string | null | undefined>) {
  const normalize = (value: string) => value.toLocaleLowerCase('ru').replace(/(\d),(\d)/g, '$1.$2').replaceAll('ё', 'е')
  const text = normalize(fields.filter(Boolean).join(' '))
  return normalize(query.trim()).split(/\s+/).every((part) => text.includes(part))
}

export function orderNextStep(status: string) {
  switch (status) {
    case 'new':
    case 'submitted': return 'Дождитесь подтверждения поставщика.'
    case 'confirmed':
    case 'processing':
    case 'ready_for_dispatch':
    case 'picking': return 'Поставщик готовит заказ.'
    case 'in_transit':
    case 'in_delivery': return 'Ожидайте доставку.'
    case 'delivered':
    case 'completed':
    case 'accepted_partial': return 'Проверьте позиции и отметьте приёмку.'
    case 'accepted_full': return 'Заказ принят полностью.'
    case 'cancelled': return 'Заказ отменён.'
    default: return null
  }
}

const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', minimumFractionDigits: 0 })

export function MobileStockOrder({ token, orgId, buyerName, branches, locationId, locationName, suppliers, initialSearch, onBack,
  batch, unmatched, step, next }: {
  token: string | null
  orgId: string
  buyerName: string
  branches: BranchCard[]
  locationId: string
  locationName: string
  suppliers: SupplierCard[]
  initialSearch: string
  onBack: () => void
  batch?: SupplierBatch
  unmatched?: DirectOrderItem[]
  step?: string
  next?: { name: string; proceed: () => void }
}) {
  const qc = useQueryClient()
  const [supplier, setSupplier] = useState(batch?.supplier.id ?? '')
  const [q, setQ] = useState(initialSearch)
  const [lines, setLines] = useState<OrderLine[]>(batch?.lines ?? [])
  const [comment, setComment] = useState('')
  const [destinationId, setDestinationId] = useState('')
  const [desiredDate, setDesiredDate] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('cash')
  const attempt = useRef<{ payload: string; key: string } | null>(null)
  const pickup = useQuery({
    queryKey: ['stock-order-pickup-branches', orgId],
    queryFn: () => fetchPickupBranches(token, orgId, branches),
    enabled: Boolean(orgId && token),
  })
  const destination = pickup.data?.find((branch) => branch.id === destinationId)
  const timezone = resolveServiceTimezone(destination?.timezone, destination?.city)
  const earliestDate = ymdInTimezone(new Date(), timezone)
  const catalog = useQuery({
    queryKey: ['order-supplier-catalog', supplier],
    queryFn: () => apiRequest<{ items: CommerceProduct[] }>(`/v1/commerce/products?organization_id=${encodeURIComponent(supplier)}`, { token }),
    enabled: Boolean(supplier && token),
  })
  const send = useMutation({
    mutationFn: () => {
      const body = {
        buyer_org_id: orgId,
        supplier_org_id: supplier,
        location_id: locationId,
        destination_branch_id: destination?.id,
        desired_at: desiredDate ? datetimeLocalToIso(`${desiredDate}T12:00`, timezone) : undefined,
        payment_method: paymentMethod,
        comment: comment.trim(),
        items: lines.map((row) => ({ product_id: row.product.id, qty: Number(row.qty) })),
      }
      const payload = JSON.stringify(body)
      if (attempt.current?.payload !== payload) attempt.current = { payload, key: newIdempotencyKey() }
      return apiRequest<SupplierOrder>('/v1/commerce/supplier-orders', { token, body, idempotencyKey: attempt.current.key })
    },
    onSuccess: () => {
      for (const key of ['commerce-supplier-orders', 'me-inventory', 'me-inventory-receipts', 'commerce-stock', 'repeat-options']) {
        void qc.invalidateQueries({ queryKey: [key] })
      }
    },
  })
  useEffect(() => { window.scrollTo(0, 0) }, [send.isSuccess])
  const offers = (catalog.data?.items ?? []).filter((p) => p.published && p.for_sale && p.organization_id === supplier
    && matchesStockSearch(q, p.name, p.brand, p.sku, p.volume_label))
  const total = lines.reduce((sum, line) => sum + Math.round((Number(line.qty) || 0) * line.product.price_minor), 0)
  const canSend = Boolean(supplier && locationId && lines.length && lines.every((line) =>
    line.product.organization_id === supplier && Number.isFinite(Number(line.qty)) && Number(line.qty) > 0)
    && (!destinationId || destination) && (!desiredDate || desiredDate >= earliestDate) && !send.isPending)
  const status = send.data?.status
  const nextStep = status ? orderNextStep(status) : null

  return (
    <main className="saloni-mobile-screen" aria-labelledby="saloni-order-title">
      <header className="saloni-mobile-bar">
        <button type="button" className="saloni-control" onClick={onBack} disabled={send.isPending}>← К складу</button>
        <Link to="/" className="home-logo" aria-label="На главную"><BrandLogo size="sm" /></Link>
      </header>
      {send.data ? (
        <div className="saloni-mobile-body">
          <h1 id="saloni-order-title">Заказ создан</h1>
          <section className="saloni-summary" role="status">
            <div><h2>{status ? supplierOrderLabel(status) : 'Статус уточняется'}</h2><strong>{rubles.format(send.data.total_minor / 100)}</strong></div>
            {destination && <p>Получение: {[destination.name, destination.address_line].filter(Boolean).join(' · ')}</p>}
            {send.data.desired_at && <p>Желаемая дата: {formatLocalInTimezone(send.data.desired_at, timezone, { dateStyle: 'long' })}</p>}
            {send.data.payment_method && <p>Оплата: {paymentMethodLabel(send.data.payment_method)}</p>}
            {nextStep && <p>{nextStep}</p>}
          </section>
          {next && <button className="saloni-control saloni-control--primary" type="button" onClick={next.proceed}>Следующий поставщик · {next.name}</button>}
          <Link className="saloni-control" replace={!next} to={inventoryPath(`/cosmetics/orders?highlight=${encodeURIComponent(send.data.id)}`, orgId)}>Открыть заказ</Link>
        </div>
      ) : (
        <>
          <form id="saloni-stock-order" className="saloni-mobile-body" onSubmit={(event) => {
            event.preventDefault()
            if (canSend) send.mutate()
          }}>
            <h1 id="saloni-order-title">Новый заказ</h1>
            <p className="saloni-meta">Заказчик: {buyerName} · Склад: {locationName}</p>
            {step && <p role="status">{step}</p>}
            {!!unmatched?.length && <section className="saloni-summary">
              <h2>Подберите вручную</h2>
              <p>Эти позиции не добавлены. Проверьте оттенок и единицы измерения.</p>
              {unmatched.map((item, index) => <button key={index} className="saloni-control" type="button"
                onClick={() => setQ(item.name)} disabled={send.isPending}>
                Найти {item.name} · {item.qty} {item.unit ? unitLabel(item.unit) : ''}
              </button>)}
            </section>}
            <fieldset className="saloni-stack saloni-order-fields" disabled={send.isPending}>
              <label htmlFor="saloni-order-supplier">Поставщик *</label>
              <select id="saloni-order-supplier" className="saloni-input" required value={supplier} disabled={Boolean(batch)}
                onChange={(event) => { setSupplier(event.target.value); setLines([]); send.reset() }}>
                <option value="">Выберите поставщика</option>
                {suppliers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              {!suppliers.length && <p role="status">Нет доступных поставщиков.</p>}
              <label htmlFor="saloni-order-search">Поиск товаров</label>
              <input id="saloni-order-search" className="saloni-input" type="search" value={q}
                placeholder="Артикул, оттенок или название" onChange={(event) => setQ(event.target.value)} />
              {!supplier ? <p className="saloni-meta">Выберите поставщика, чтобы увидеть его каталог.</p>
                : catalog.isLoading ? <p role="status">Загружаем каталог…</p>
                : catalog.isError ? <p role="alert">Не удалось загрузить каталог поставщика.</p>
                : offers.length === 0 ? <p>Подходящих товаров нет.</p>
                : (
                  <div className="saloni-order-offers" aria-label="Каталог поставщика" tabIndex={0}>
                    {offers.map((product) => {
                      const added = lines.some((line) => line.product.id === product.id)
                      return <button key={product.id} className="saloni-control saloni-order-offer" type="button" disabled={added}
                        onClick={() => setLines((current) => [...current, { product, qty: '1' }])}>
                        <span><strong>{product.brand} {product.name}</strong><small>{[product.sku, product.volume_label].filter(Boolean).join(' · ')}</small></span>
                        <span>{added ? 'Добавлен' : '+ Добавить'}</span>
                      </button>
                    })}
                  </div>
                )}
              {lines.length > 0 && (
                <section className="saloni-stack">
                  <h2>Позиции заказа</h2>
                  {lines.map(({ product, qty }) => (
                    <div className="saloni-summary" key={product.id}>
                      <div>
                        <span className="saloni-stack"><strong>{product.name}</strong><span>{rubles.format(product.price_minor / 100)} за {unitLabel(product.unit)}</span></span>
                        <label className="saloni-stack">Количество
                          <input className="saloni-input saloni-order-qty" type="number" inputMode="decimal" step="0.001" min="0.001" required
                            aria-label={`Количество: ${product.name}`} value={qty}
                            onChange={(event) => setLines((current) => current.map((line) => line.product.id === product.id ? { ...line, qty: event.target.value } : line))} />
                        </label>
                      </div>
                      <button className="saloni-control saloni-order-remove" type="button" onClick={() => setLines((current) => current.filter((line) => line.product.id !== product.id))}>Убрать позицию</button>
                    </div>
                  ))}
                </section>
              )}
              <label htmlFor="saloni-order-destination">Филиал получения</label>
              <select id="saloni-order-destination" className="saloni-input" value={destinationId}
                onChange={(event) => setDestinationId(event.target.value)} disabled={pickup.isLoading}>
                <option value="">Напрямую у поставщика</option>
                {pickup.data?.map((branch) => (
                  <option key={branch.id} value={branch.id}>{[branch.name, branch.city, branch.address_line].filter(Boolean).join(' · ')}</option>
                ))}
              </select>
              {destination?.address_line && <p className="saloni-meta">{destination.address_line}</p>}
              {!destinationId && <p className="saloni-meta">Получение согласуйте с поставщиком. После передачи товара подтвердите приёмку на складе.</p>}
              {pickup.isLoading && <p className="saloni-meta" role="status">Загружаем филиалы получения…</p>}
              {pickup.isError && <p className="saloni-alert" role="alert">Не удалось загрузить филиалы получения.</p>}
              {pickup.isSuccess && !pickup.data.length && <p className="saloni-meta">Нет доступных филиалов получения. Можно оформить заказ на выбранный склад.</p>}
              <label htmlFor="saloni-order-date">Желаемая дата доставки</label>
              <input id="saloni-order-date" className="saloni-input" type="date" min={earliestDate} value={desiredDate}
                onChange={(event) => setDesiredDate(event.target.value)} />
              <label htmlFor="saloni-order-payment">Способ оплаты</label>
              <select id="saloni-order-payment" className="saloni-input" value={paymentMethod}
                onChange={(event) => setPaymentMethod(event.target.value)}>
                {PAYMENT_METHOD_OPTIONS.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}
              </select>
              <label htmlFor="saloni-order-note">Комментарий</label>
              <input id="saloni-order-note" className="saloni-input" value={comment} onChange={(event) => setComment(event.target.value)} />
            </fieldset>
            {send.isError && <p className="saloni-alert" role="alert">{userError(send.error, 'Не удалось создать заказ')}</p>}
          </form>
          <footer className="saloni-actions">
            <div className="row between"><span>Итого</span><strong>{rubles.format(total / 100)}</strong></div>
            <button type="submit" form="saloni-stock-order" className="saloni-control saloni-control--primary" disabled={!canSend}>
              {send.isPending ? 'Создаём…' : 'Создать заказ'}
            </button>
          </footer>
        </>
      )}
    </main>
  )
}
