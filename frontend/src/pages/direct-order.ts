import type { CommerceProduct, SupplierCard } from '@/shared/lib/commerce'

export type DirectOrderItem = { productId: string; name: string; qty: number; unit?: string }
export type DirectOrderDraft = { orgId?: string; items: DirectOrderItem[] }
export type OrderLine = { product: CommerceProduct; qty: string }
export type SupplierBatch = { supplier: SupplierCard; lines: OrderLine[] }

export function readDirectOrder(state: unknown): DirectOrderDraft | undefined {
  const draft = (state as { directOrder?: DirectOrderDraft } | null)?.directOrder
  if (!draft || !Array.isArray(draft.items) || !draft.items.length) return
  if (draft.orgId !== undefined && typeof draft.orgId !== 'string') return
  if (!draft.items.every((item) => item && typeof item.productId === 'string'
    && typeof item.name === 'string' && Number.isFinite(item.qty) && item.qty > 0)) return
  return draft
}

// A formula may contain several doses of one product, even across different mixtures.
// Never substitute a similar shade by name or guess a conversion between grams and tubes.
export function groupDirectOrder(
  items: DirectOrderItem[], products: CommerceProduct[], suppliers: SupplierCard[],
) {
  const byId = new Map(products.map((p) => [p.id, p]))
  const batches = new Map<string, SupplierBatch>()
  const unmatched: DirectOrderItem[] = []
  for (const item of items) {
    const product = byId.get(item.productId)
    const supplier = suppliers.find((s) => s.id === product?.organization_id)
    if (!supplier || !product?.published || !product.for_sale
      || (item.unit && product.unit && item.unit !== product.unit)) {
      unmatched.push(item)
      continue
    }
    const batch: SupplierBatch = batches.get(supplier.id) ?? { supplier, lines: [] }
    const line = batch.lines.find((row) => row.product.id === product.id)
    const qty = Number(((line ? Number(line.qty) : 0) + item.qty).toFixed(3))
    if (line) line.qty = String(qty)
    else batch.lines.push({ product, qty: String(qty) })
    batches.set(supplier.id, batch)
  }
  return { batches: [...batches.values()], unmatched }
}
