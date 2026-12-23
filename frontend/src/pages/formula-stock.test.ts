import { describe, expect, it } from 'vitest'
import { compareFormula, readIngredient, type ColorRecipe } from './formula-stock'
import type { InventoryItem } from './inventory-helpers'

const row: InventoryItem = {
  product_id: 'p', brand: 'EPICA', product_name: 'ColorShade 8.1', sku: 'E-081', unit: 'г',
  qty_on_hand: 50, qty_reserved: 20, available: 30, qty_incoming: 5, status: 'ok',
}
const recipe: ColorRecipe = { id: 'r', created_at: '2026-01-02', brand: 'EPICA',
  components: [{ label: '8.1 30g' }, { name: 'E-081', qty: '15,5', unit: 'г' }] }

describe('повтор состава окрашивания', () => {
  it('показывает ошибку для старых повреждённых записей и не заказывает их', () => {
    for (const components of [{}, [null], [{ label: 81, qty: '5 г' }], [{ label: '8.1', brand: {}, qty: 1 }]]) {
      const result = compareFormula({ ...recipe, components } as ColorRecipe, [row])
      expect(result.order).toEqual([])
      expect(result.unresolved).toHaveLength(1)
      expect(result.unresolved[0].message).toContain('Не удалось прочитать')
    }
  })
  it('сначала суммирует дозы, учитывает резерв и остаток поставки один раз', () => {
    const { lines, order } = compareFormula(recipe, [row])
    expect(lines[0]).toMatchObject({ required: 45.5, available: 30, incoming: 5 })
    expect(order).toEqual([{ productId: 'p', name: row.product_name, unit: 'г', qty: 10.5 }])
    expect(compareFormula(recipe, [{ ...row, qty_incoming: 16 }]).order).toHaveLength(0)
  })
  it('не подменяет неоднозначный оттенок и позволяет выбрать его вручную', () => {
    const rows = [row, { ...row, product_id: 'other' }]
    const check = compareFormula(recipe, rows)
    expect(check.unresolved).toHaveLength(2)
    expect(check.order.every(line => !line.productId)).toBe(true)
    expect(compareFormula(recipe, rows, { 0: 'p', 1: 'p' }).order[0].qty).toBe(10.5)
  })
  it('пересчитывает одинаковые единицы в упаковки, не переводит массу в объём', () => {
    const unit = { ...row, unit: 'pcs', available: 0, qty_incoming: 0, volume_label: '30 г' }
    expect(compareFormula(recipe, [unit]).order[0].qty).toBe(2)
    expect(compareFormula(recipe, [{ ...unit, volume_label: '100 мл' }]).unresolved).toHaveLength(2)
  })
  it('не считает номер оттенка дозой и не раскрывает скрытый состав', () => {
    expect(readIngredient('8.1').qty).toBeNaN()
    expect(compareFormula({ ...recipe, redacted: true }, [row])).toEqual({ lines: [], unresolved: [], order: [] })
    expect(compareFormula({ ...recipe, components: ['8.1'] }, [row]).order).toEqual([])
  })
  it('сохраняет ID отсутствующей позиции и не заменяет её по схожему названию', () => {
    const result = compareFormula({ ...recipe, components: [{ product_id: 'q', name: '8.1', grams: 28 }] }, [row])
    expect(result.order).toEqual([{ productId: 'q', name: '8.1', qty: 28, unit: 'g' }])
  })
})
