import { describe, expect, it } from 'vitest'
import type { KnowledgeArticle } from './types'
import { groupPalette, shadeFor, sheetForArticle } from './palette'

const article: KnowledgeArticle = {
  id: 'a', title: 'COLORSHADE 8.1 Крем-краска', category: 'Окрашивание / Крем краска',
  brand: 'EPICA Professional', author_name: 'Поставщик', created_at: '',
}
const shade = (code: string, direction: string, id = code): KnowledgeArticle => ({
  ...article, id, product_sheet: { shadeCode: code, shadeName: direction, series: 'COLORSHADE' },
})

describe('manufacturer palettes', () => {
  it('uses the supplied sheet and never guesses a shade from a volume or formula', () => {
    const content = JSON.stringify({ type: 'doc', content: [{ type: 'productSheet', attrs: { shadeCode: '8.1', sku: '91022' } }] })
    const full = { ...article, content_format: 'doc_json', content }
    expect(sheetForArticle(full).sku).toBe('91022')
    expect(shadeFor(full)?.code).toBe('8.1')
    expect(shadeFor(article)).toBeUndefined()
    expect(shadeFor({ ...full, content: 'damaged' })).toBeUndefined()
  })

  it('keeps suffixes and zeroes, deduplicates pages, separates brands and sorts numerically', () => {
    const items = [shade('10.11', 'Металлик'), shade('6.11', 'Металлик'), shade('6.11', 'Металлик'),
      shade('0.0N', 'Corrector'), shade('6.00', 'Натуральный'), { ...shade('8.11', 'Металлик'), brand: 'Другой бренд' }]
    const { lines } = groupPalette(items, '', 'asc')
    expect(lines.map((l) => l.count)).toEqual([4, 1])
    expect(lines[0].tones.flatMap((t) => t.shades.map((s) => s.code))).toEqual(['0.0N', '6.00', '6.11', '10.11'])
    const filtered = groupPalette(items, 'Металлик', 'desc')
    expect(filtered.lines[0].tones[0].shades.map((s) => s.code)).toEqual(['10.11', '6.11'])
    expect(filtered.directions.length).toBe(3)
  })
})
