import { describe, expect, it } from 'vitest'
import {
  emptyRecommendationMessage,
  knowledgeProductPath,
  knowledgeServiceQuery,
  recommendationContextLabel,
  shortageKnowledgeLabel,
  productAudienceLabel,
  articleAudienceBadges,
  clientVisibleProducts,
  loadLinkedProducts,
  knowledgeEmptyTitle,
  knowledgeCoverClearValue,
  parseKnowledgeDoc,
  buildKnowledgeCategoryTree,
  knowledgeSeriesLabel,
  knowledgeSectionTone,
  knowledgeSectionToneClass,
} from './knowledge-helpers'

describe('knowledge-helpers', () => {
  it('finds available products after eight hidden links with bounded parallel requests', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => String(i + 1))
    let active = 0
    let peak = 0
    const items = await loadLinkedProducts(ids, async (id) => {
      active++
      peak = Math.max(peak, active)
      await Promise.resolve()
      active--
      return Number(id) <= 8 ? null : { id }
    }, new AbortController().signal)
    expect(items).toEqual([{ id: '9' }, { id: '10' }])
    expect(peak).toBeLessThanOrEqual(4)
  })

  it('builds product and recommendation query paths', () => {
    expect(knowledgeProductPath('abc')).toBe('/knowledge?product_id=abc')
    expect(knowledgeServiceQuery({
      serviceId: 's1',
      organizationId: 'o1',
      productIds: ['p1', 'p2'],
    })).toContain('service_id=s1')
    expect(knowledgeServiceQuery({ productIds: ['p1'] })).toContain('product_id=p1')
  })

  it('labels recommendation context without inventing chemistry', () => {
    expect(recommendationContextLabel('product')).toBe('По продукту')
    expect(recommendationContextLabel('service')).toBe('По услуге')
    expect(emptyRecommendationMessage(undefined, 'product')).toContain('пока нет')
    expect(emptyRecommendationMessage('Для этого материала нет сохранённой рекомендации')).toContain('нет сохранённой')
  })

  it('maps availability status to knowledge copy', () => {
    expect(shortageKnowledgeLabel('available')).toContain('наличии')
    expect(shortageKnowledgeLabel('incoming')).toContain('пути')
    expect(shortageKnowledgeLabel('orderable')).toContain('Не хватает')
    expect(shortageKnowledgeLabel('unavailable')).toContain('Невозможно')
  })

  it('uses human audience labels instead of API enums', () => {
    expect(productAudienceLabel('all')).toBe('Для домашнего ухода')
    expect(productAudienceLabel('professional_only')).toBe('Только для салонов')
    expect(productAudienceLabel(undefined)).toBe('Для домашнего ухода')
    expect(productAudienceLabel('professional_only')).not.toContain('professional')
  })

  it('builds master audience badges for home, professional and mixed articles', () => {
    expect(articleAudienceBadges({ home_care: true, professional: false, audience_kind: 'home' })).toEqual([
      { id: 'home', label: 'Для домашнего ухода' },
    ])
    expect(articleAudienceBadges({ home_care: false, professional: true, audience_kind: 'professional' })).toEqual([
      { id: 'pro', label: 'Профессиональный материал' },
    ])
    expect(articleAudienceBadges({ home_care: true, professional: true, audience_kind: 'mixed' })).toHaveLength(2)
  })

  it('hides professional products from client related lists', () => {
    const items = [
      { id: '1', audience: 'all' },
      { id: '2', audience: 'professional_only' },
    ]
    expect(clientVisibleProducts(items, false).map((p) => p.id)).toEqual(['1'])
    expect(clientVisibleProducts(items, true)).toHaveLength(2)
  })

  it('uses role-aware empty copy', () => {
    expect(knowledgeEmptyTitle(false, false)).toBe('В базе знаний пока нет материалов для домашнего ухода.')
    expect(knowledgeEmptyTitle(true, false)).toBe('Материалы не найдены.')
    expect(knowledgeEmptyTitle(true, true)).toBe('Ничего не найдено')
    expect(knowledgeEmptyTitle(false, true)).toBe('Ничего не найдено')
  })

  it('clears article cover with empty string, not a placeholder id', () => {
    expect(knowledgeCoverClearValue('abc')).toBe('abc')
    expect(knowledgeCoverClearValue(null)).toBe('')
    expect(knowledgeCoverClearValue(undefined)).toBe('')
  })

  it('loads article docs from JSON objects or strings', () => {
    const obj = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Majirel' }] }] }
    expect(parseKnowledgeDoc(obj, 'doc_json')).toEqual(obj)
    expect(parseKnowledgeDoc(JSON.stringify(obj), 'doc_json')).toEqual(obj)
    expect(parseKnowledgeDoc({ content: obj.content }, 'doc_json')).toEqual(obj)
    expect(parseKnowledgeDoc([obj], 'doc_json')).toEqual(obj)
    expect(parseKnowledgeDoc(undefined, 'doc_json').type).toBe('doc')
  })

  it('builds a category tree and recognizes real series names', () => {
    const nestedFirst = buildKnowledgeCategoryTree([
      { value: 'Уход за волосами / Шампуни', count: 3 },
      { value: 'Уход за волосами', count: 2 },
    ])
    expect(nestedFirst[0].count).toBe(5)
    expect(nestedFirst[0].children[0].name).toBe('Шампуни')
    const tree = buildKnowledgeCategoryTree([
      { value: 'Окрашивание и осветление / Окрашивание / Крем краска', count: 4 },
      { value: 'Окрашивание и осветление / Окрашивание / Гель краска', count: 2 },
      { value: 'Колористика', count: 9 },
      { value: 'Наборы', count: 3 },
    ])
    expect(tree.map((node) => node.name)).toEqual(['Окрашивание и осветление', 'Наборы'])
    expect(tree[0]?.name).toBe('Окрашивание и осветление')
    expect(tree[0]?.count).toBe(6)
    expect(tree[0]?.children[0]?.children.map((node) => node.name)).toEqual(['Крем краска', 'Гель краска'])
    expect(knowledgeSeriesLabel('COLORSHADE 7.1 Крем-краска русый пепельный')).toBe('COLORSHADE')
    expect(knowledgeSeriesLabel('Палитра оттенков краски COLORSHADE/COLORDREAM')).toBe('')
  })

  it('maps section labels to stable design-token tones', () => {
    expect(knowledgeSectionTone('Окрашивание и осветление / Окрашивание')).toBe('primary')
    expect(knowledgeSectionTone('Уход за волосами')).toBe('success')
    expect(knowledgeSectionTone('Стайлинг')).toBe('warning')
    expect(knowledgeSectionTone('Химическая завивка')).toBe('danger')
    expect(knowledgeSectionTone('')).toBe('neutral')
    expect(knowledgeSectionTone('Неизвестный раздел')).toBe(knowledgeSectionTone('Неизвестный раздел'))
    expect(knowledgeSectionToneClass('Наборы')).toContain('kb-tone--warning')
  })
})
