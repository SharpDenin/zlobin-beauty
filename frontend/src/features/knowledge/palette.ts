import type { KnowledgeArticle } from './types'
import { knowledgeSeriesLabel, parseKnowledgeDoc } from '@/pages/knowledge-helpers'

export type ProductSheet = {
  series?: string
  shadeName?: string
  shadeCode?: string
  sku?: string
  volume?: string
}

export function sheetForArticle(article: KnowledgeArticle): ProductSheet {
  if (article.product_sheet) return article.product_sheet
  const attrs = parseKnowledgeDoc(article.content, article.content_format).content?.find((n) => n.type === 'productSheet')?.attrs
  const field = (name: string) => typeof attrs?.[name] === 'string' ? attrs[name].trim() : ''
  return { series: field('series'), shadeName: field('shadeName'), shadeCode: field('shadeCode'), sku: field('sku'), volume: field('volume') }
}

/** Only use supplier-provided application instructions, never inferred mixing ratios. */
export function shadeUsage(article: KnowledgeArticle) {
  const nodes = parseKnowledgeDoc(article.content, article.content_format).content ?? []
  const usage: string[] = []
  let reading = false
  for (const node of nodes) {
    const text = node.content?.map((part) => part.text ?? '').join('').trim()
    if (node.type === 'heading') {
      if (reading) break
      reading = /^(применение|способ применения)$/i.test(text ?? '')
    } else if (reading && text && node.type === 'paragraph') {
      usage.push(text)
    }
  }
  return usage
}

export type Shade = {
  article: KnowledgeArticle
  series: string
  code: string
  direction: string
}

export function shadeFor(article: KnowledgeArticle): Shade | undefined {
  const sheet = sheetForArticle(article)
  const code = sheet.shadeCode?.trim().replace(',', '.')
  if (!code || !/(краск|окрашив|красител|колорист|оттеночн)/i.test(article.category + ' ' + article.title)) return
  const series = sheet.series || knowledgeSeriesLabel(article.title) || article.category.split(' / ').at(-1) || 'Красители'
  // Earlier imports included a social counter at the end of one shade label.
  const label = sheet.shadeName?.replace(/\s+Нравится\d+:\d+$/, '').trim()
  const direction = label === 'Corrector' ? 'Корректоры' : label || 'Другие оттенки'
  return { article, code, series, direction }
}

const compare = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' }).compare

export function groupPalette(articles: KnowledgeArticle[], direction: string, order: string) {
  const directions = new Set<string>()
  const groups = new Map<string, { series: string; brand: string; tones: Map<string, Shade[]>; count: number }>()
  const seen = new Set<string>()
  for (const article of articles) {
    if (seen.has(article.id)) continue
    seen.add(article.id)
    const shade = shadeFor(article)
    if (!shade) continue
    directions.add(shade.direction)
    if (direction && direction !== shade.direction) continue
    const brand = article.brand || article.author_name
    const key = JSON.stringify([brand, shade.series, article.author_org_id])
    const group = groups.get(key) ?? { series: shade.series, brand, tones: new Map<string, Shade[]>(), count: 0 }
    const items = group.tones.get(shade.direction) ?? []
    items.push(shade)
    group.tones.set(shade.direction, items)
    group.count++
    groups.set(key, group)
  }
  const lines = [...groups].map(([key, group]) => {
    const tones = [...group.tones].map(([name, shades]) => ({
      name, shades: shades.sort((a, b) => (order === 'desc' ? -1 : 1) * compare(a.code, b.code) || compare(a.article.title, b.article.title)),
    }))
    tones.sort((a, b) => {
      if (order === 'name') return compare(a.name, b.name)
      const byNumber = compare(a.shades[0].code, b.shades[0].code)
      if (order === 'asc' || order === 'desc') return (order === 'desc' ? -1 : 1) * byNumber
      return b.shades.length - a.shades.length || byNumber
    })
    return { key, series: group.series, brand: group.brand, count: group.count, tones }
  }).sort((a, b) => b.count - a.count || compare(a.series, b.series))
  return { lines, directions: [...directions].sort(compare) }
}
