import { describe, expect, it } from 'vitest'
import { calendarWeekDays } from '@/pages/CalendarMastersWeek'

describe('calendarWeekDays', () => {
  it('returns Monday in the branch timezone even if the device date is still Sunday', () => {
    const timezone = 'Asia/Krasnoyarsk'
    const days = calendarWeekDays(new Date('2026-11-15T20:00:00Z'), timezone)
    expect(days[0]).toEqual({ ymd: '2026-11-16', label: 'Пн' })
  })

  it('shows the correct weekday labels for a Thursday start', () => {
    const days = calendarWeekDays(new Date('2026-11-18T20:00:00Z'), 'Asia/Krasnoyarsk')
    expect(days.map(day => day.label)).toEqual(['Чт', 'Пт', 'Сб', 'Вс', 'Пн', 'Вт', 'Ср'])
    expect(days[6].ymd).toBe('2026-11-25')
  })
})
