export function shopStockLabel(available: number, unit?: string) {
  if (!Number.isFinite(available) || available <= 0) return 'Нет в наличии'
  if (available <= 3) return unit ? `Мало · ${available} ${unit}` : `Мало · ${available}`
  return unit ? `В наличии · ${available} ${unit}` : 'В наличии'
}

export function shopStockTone(available: number): 'ok' | 'low' | 'out' {
  if (!Number.isFinite(available) || available <= 0) return 'out'
  if (available <= 3) return 'low'
  return 'ok'
}

// Older orders may have no recorded deliveries. A zero on one line of
// a partially delivered order is meaningful and must not fall back to qty.
export function fulfillmentLines<T extends { qty: number; qty_delivered?: number }>(items: T[] = []) {
  const recorded = items.some((item) => (item.qty_delivered ?? 0) > 0)
  return items.map((item) => {
    const actual = recorded ? item.qty_delivered ?? 0 : item.qty
    return { ...item, actual, quantityLabel: actual === item.qty ? String(actual) : `${actual} из ${item.qty}` }
  })
}

export function shopLineTotal(qty: number, priceMinor: number) {
  return Math.round(qty * priceMinor)
}

export function nextCartQty(current: number, delta: number, available: number) {
  const next = current + delta
  if (next <= 0) return 0
  if (Number.isFinite(available) && next > available) return available
  return next
}

export function cartLineInsufficient(qty: number, available: number) {
  return qty > available
}

export function shopHasActiveFilters(brand: string, categoryId: string, search: string) {
  return Boolean(brand || categoryId || search.trim())
}

export function shopOrderIsTerminal(status: string) {
  return status === 'cancelled' || status.startsWith('cancelled') || status === 'received' || status === 'delivered'
}
