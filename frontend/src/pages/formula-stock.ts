import type { DirectOrderItem } from './direct-order'
import type { InventoryItem } from './inventory-helpers'

export type FormulaPart = string | {
  product_id?: string; brand?: string; label?: string; name?: string; code?: string
  amount?: number | string; grams?: number | string; qty?: string | number; unit?: string; proportion?: string
}

// Legacy records could contain arbitrary JSON, including null entries.
export function isFormulaPart(value: unknown): value is FormulaPart {
  if (typeof value === 'string') return Boolean(value.trim())
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return ['name', 'label', 'code', 'product_id'].some(key => typeof row[key] === 'string' && row[key].trim())
    && ['name', 'label', 'code', 'product_id', 'brand', 'unit', 'proportion'].every(key => row[key] == null || typeof row[key] === 'string')
    && ['qty', 'grams', 'amount'].every(key => row[key] == null || typeof row[key] === 'number' || typeof row[key] === 'string')
}

export type ColorRecipe = {
  id: string
  created_at: string
  name?: string
  brand?: string
  components?: FormulaPart[]
  redacted?: boolean
  repeat_requested?: boolean
  visit_id?: string
}

const normalize = (s?: string) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
const round = (n: number) => Math.round(n * 1000) / 1000

function measure(unit?: string) {
  const name = normalize(unit).replace(/\.$/, '')
  if (['g', 'г', 'гр', 'грамм'].includes(name)) return 'g'
  if (['ml', 'мл'].includes(name)) return 'ml'
  if (['шт', 'pcs', 'pc', 'штук', 'тюбик'].includes(name)) return 'pcs'
  return name
}

function dose(text: string) {
  const match = text.trim().match(/^(\d+(?:[.,]\d+)?)\s*([а-яёa-z.]+)?$/i)
  return { qty: Number(match?.[1]?.replace(',', '.')), unit: measure(match?.[2]) }
}

export function readIngredient(part: FormulaPart, fallbackBrand?: string) {
  const component = typeof part === 'string' ? { label: part } : part
  const name = (component.name || component.label || component.code || '').trim()
  const brand = component.brand || fallbackBrand
  const amount = component.grams != null ? String(component.grams) + ' г'
    : String(component.qty ?? component.amount ?? '')
  // Only parse an inline dose with an explicit unit. "8.1" alone is a shade.
  const text = !amount && name.match(/^(.+?)\s+(\d+(?:[.,]\d+)?\s*(?:г|гр|g|мл|ml|шт|pcs)\.?)$/i)
  const parsed = dose(text ? text[2] : amount)
  return {
    id: component.product_id, name: text ? text[1] : name, brand, qty: parsed.qty,
    unit: parsed.unit || measure(component.unit),
  }
}

export type Ingredient = ReturnType<typeof readIngredient>
export type StockLine = DirectOrderItem & { required: number; available: number; incoming: number }

function resolveStock(ingredient: Ingredient, items: InventoryItem[]) {
  if (ingredient.id) return items.find(row => row.product_id === ingredient.id)
  const key = normalize(ingredient.name)
  const brand = normalize(ingredient.brand)
  if (!key) return
  const candidates = items.filter(row => {
    if (brand && normalize(row.brand) !== brand) return false
    return normalize(row.product_name) === key || normalize(row.sku) === key
      || (brand && /^\d+[./]\d+$/.test(key) && normalize(row.product_name).split(/\s+/).includes(key))
  })
  return candidates.length === 1 ? candidates[0] : undefined
}

export function compareFormula(recipe: ColorRecipe, items: InventoryItem[], overrides: Record<number, string> = {}) {
  const totals = new Map<string, StockLine>()
  const unresolved: Array<{ index: number; part: Ingredient; message: string; needsProduct?: boolean }> = []
  if (recipe.redacted) return { lines: [], unresolved, order: [] }
  const components = recipe.components ?? []
  for (const [index, raw] of (Array.isArray(components) ? components : [null]).entries()) {
    if (!isFormulaPart(raw)) {
      unresolved.push({ index, part: readIngredient('Компонент ' + (index + 1)), message: 'Не удалось прочитать дозировку. Проверьте состав.' })
      continue
    }
    const part = readIngredient(raw, recipe.brand)
    const row = resolveStock({ ...part, id: overrides[index] || part.id }, items)
    if (!(Number.isFinite(part.qty) && part.qty > 0) || !part.unit) {
      unresolved.push({ index, part, message: 'Уточните количество и единицу измерения' })
      continue
    }
    if (!row && !part.id) {
      unresolved.push({ index, part, needsProduct: true, message: 'Выберите товар или подберите его у поставщика' })
      continue
    }
    const unit = measure(row?.unit ?? part.unit)
    let required = part.qty
    if (unit !== part.unit) {
      const pack = dose(row?.volume_label ?? '')
      if (unit !== 'pcs' || pack.unit !== part.unit || !(pack.qty > 0)) {
        unresolved.push({ index, part, message: 'Проверьте единицы измерения и объём упаковки' })
        continue
      }
      required /= pack.qty
    }
    const productId = row?.product_id ?? part.id!
    const prev = totals.get(productId)
    if (prev && measure(prev.unit) !== unit) {
      unresolved.push({ index, part, message: 'У одного товара разные единицы измерения' })
      continue
    }
    const available = Math.max(0, row?.available ?? 0)
    const incoming = Math.max(0, row?.qty_incoming ?? 0)
    const total = (prev?.required ?? 0) + required
    const shortage = Math.max(0, total - available - incoming)
    totals.set(productId, {
      productId, name: row?.product_name || part.name, unit: row?.unit || part.unit, required: total, available, incoming,
      qty: unit === 'pcs' ? Math.max(0, Math.ceil(shortage - 1e-9)) : round(shortage),
    })
  }
  const lines = [...totals.values()].map(line => ({ ...line, required: round(line.required) }))
  const order: DirectOrderItem[] = lines.filter(line => line.qty > 0).map(({ productId, name, qty, unit }) => ({ productId, name, qty, unit }))
  for (const { part, needsProduct } of unresolved) {
    if (needsProduct && part.name) {
      order.push({ productId: '', name: [part.brand, part.name].filter(Boolean).join(' '), qty: part.qty, unit: part.unit })
    }
  }
  return { lines, unresolved, order }
}
