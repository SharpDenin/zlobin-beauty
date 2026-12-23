import { useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { fetchSuppliers, type BranchCard, type CommerceProduct } from '@/shared/lib/commerce'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { groupDirectOrder, type DirectOrderDraft } from './direct-order'
import { MobileStockOrder } from './MobileStockOrder'

export function DirectStockOrder({ token, orgId, buyerName, branches, locationId, draft, initialSearch, onBack }: {
  token: string | null
  orgId: string
  buyerName: string
  branches: BranchCard[]
  locationId: string
  draft?: DirectOrderDraft
  initialSearch: string
  onBack: () => void
}) {
  const suppliers = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => fetchSuppliers(token),
    enabled: Boolean(token),
  })
  const ids = [...new Set(draft?.items.map((item) => item.productId).filter(Boolean))]
  const products = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['direct-order-product', id, orgId],
      queryFn: () => apiRequest<CommerceProduct>(`/v1/commerce/products/${encodeURIComponent(id)}`, { token }),
      enabled: Boolean(token),
      retry: false,
      refetchOnWindowFocus: false,
    })),
  })
  const [index, setIndex] = useState(0)
  if (suppliers.isLoading || products.some((query) => query.isLoading)) {
    return <main className="page"><p role="status">Подбираем товары поставщиков…</p></main>
  }
  if (!suppliers.data?.length) {
    return <main className="page stack">
      <button className="btn btn-secondary" type="button" onClick={onBack}>К складу</button>
      {suppliers.isError ? <ErrorBanner error={suppliers.error} fallbackTitle="Не удалось загрузить поставщиков" />
        : <p>Пока нет поставщиков для заказа.</p>}
      <button className="btn btn-secondary" type="button" onClick={() => void suppliers.refetch()}>Обновить</button>
    </main>
  }
  const { batches, unmatched } = groupDirectOrder(
    draft?.items ?? [], products.flatMap((query) => query.data ? [query.data] : []), suppliers.data,
  )
  const batch = batches[index]
  const next = batches[index + 1]
  return (
    <MobileStockOrder key={batch?.supplier.id ?? 'manual'} token={token}
      orgId={orgId} buyerName={buyerName} branches={branches} locationId={locationId}
      locationName="Мой склад" suppliers={suppliers.data} onBack={onBack}
      initialSearch={batch ? '' : unmatched[0]?.name ?? initialSearch}
      batch={batch} unmatched={unmatched}
      step={batches.length > 1 ? `Заказ ${index + 1} из ${batches.length}. Подтвердите отдельно для каждого поставщика.` : undefined}
      next={next ? { name: next.supplier.name, proceed: () => setIndex(index + 1) } : undefined}
    />
  )
}
