import { describe, expect, it } from 'vitest'
import { cabinetLabel, navForCabinet, navHasPath, topLevelNavCount } from '@/shared/lib/cabinet'

describe('navForCabinet', () => {
  it('uses the reduced owner side menu from the wireframes', () => {
    const nav = navForCabinet('salon_owner')
    expect(nav.side.map((l) => l.label)).toEqual([
      'Главная',
      'Календарь',
      'Клиенты',
      'Сообщения',
      'Салон',
      'Склад',
      'Справочник',
      'Настройки',
    ])
    expect(navHasPath(nav.side, '/appointments')).toBe(false)
    expect(navHasPath(nav.side, '/more')).toBe(false)
    expect(topLevelNavCount(nav.side)).toBeLessThanOrEqual(10)
  })
})

describe('cabinetLabel', () => {
  it('never uses Кабинет', () => {
    for (const kind of ['salon_owner', 'private_master', 'salon_employee', 'supplier', 'client'] as const) {
      expect(cabinetLabel(kind)).not.toMatch(/Кабинет/i)
    }
  })
})
