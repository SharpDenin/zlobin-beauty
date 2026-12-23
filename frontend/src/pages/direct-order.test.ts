import { describe, expect, it } from 'vitest'
import { inventoryPath, resolveInventoryBuyer, type CommerceProduct } from '@/shared/lib/commerce'
import { groupDirectOrder, readDirectOrder } from './direct-order'
import { collectedMinor } from './RepPage'

const suppliers = [{ id: 's1', name: 'S1' }, { id: 's2', name: 'S2' }]
const product: CommerceProduct = {
  id: 'p1', organization_id: 's1', name: '7.1', brand: 'A', unit: 'ml',
  published: true, for_sale: true, price_minor: 100, volume_label: '',
}
const dose = { productId: 'p1', name: '7.1', qty: 0.1, unit: 'ml' }

describe('Direct supplier orders', () => {
  it('uses the requested salon and fails closed on unknown or unauthorized scopes', () => {
    const orgs = [
      { organization: { type: 'salon', id: 'a', name: 'A' }, roles: ['master'], branches: [] },
      { organization: { type: 'salon', id: 'b', name: 'B' }, roles: ['owner'], branches: [] },
      { organization: { type: 'supplier', id: 'c', name: 'C' }, roles: ['owner'], branches: [] },
      { organization: { type: 'salon', id: 'd', name: 'D' }, roles: ['staff'], branches: [] },
    ]
    expect(resolveInventoryBuyer(orgs, 'solo', 'b').buyerOrgId).toBe('b')
    for (const id of ['c', 'd', 'other']) expect(resolveInventoryBuyer(orgs, 'solo', id).buyerOrgId).toBeUndefined()
    expect(resolveInventoryBuyer([], 'solo').buyerOrgId).toBe('solo')
    expect(inventoryPath('/inventory?order=direct', 'b')).toBe('/inventory?order=direct&organization_id=b')
  })
  it('splits suppliers and combines repeated ingredients without changing the dose', () => {
    const draft = { items: [dose, { ...dose, qty: 0.2 }, { ...dose, productId: 'p2' }] }
    const result = groupDirectOrder(draft.items, [product, { ...product, id: 'p2', organization_id: 's2' }], suppliers)
    expect(result.batches.map(({ supplier, lines }) => [supplier.id, lines[0].product.id, lines[0].qty]))
      .toEqual([['s1', 'p1', '0.3'], ['s2', 'p2', '0.1']])
    expect(result.unmatched).toEqual([])
    expect(readDirectOrder({ directOrder: draft })).toEqual(draft)
  })
  it('never substitutes by name, mixes units or submits hidden products', () => {
    const items = [dose, { ...dose, productId: '' }, { ...dose, productId: 'p2', unit: 'g' }, { ...dose, productId: 'p3' }]
    const products = [{ ...product, published: false }, { ...product, id: 'p2' }, { ...product, id: 'p3', for_sale: false }]
    expect(groupDirectOrder(items, products, suppliers)).toEqual({ batches: [], unmatched: items })
    expect(readDirectOrder({ directOrder: { items: [{ ...dose, qty: -1 }] } })).toBeUndefined()
    expect(readDirectOrder({ directOrder: { items: [null] } })).toBeUndefined()
  })
})

describe('Representative delivery payment', () => {
  it('accepts roubles and kopecks, rejects malformed or unsafe amounts', () => {
    expect(collectedMinor(' 1320,50 ')).toBe(132050)
    expect(collectedMinor('0.01')).toBe(1)
    expect(collectedMinor('50.5')).toBe(5050)
    for (const raw of ['12.345', '1e3', '-500', '5,', '9007199254740991', '']) expect(collectedMinor(raw)).toBe(0)
  })
})
