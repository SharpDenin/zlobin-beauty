import { describe, expect, it } from 'vitest'
import { weekStartFromDate } from '@/pages/CalendarMastersWeek'
import { zonedYmd } from '@/pages/calendar-helpers'

describe('weekStartFromDate', () => {
  it('returns Monday in the branch timezone even if the device date is still Sunday', () => {
    const timezone = 'Asia/Krasnoyarsk'
    const start = weekStartFromDate(new Date('2026-11-15T20:00:00Z'), timezone)
    expect(zonedYmd(start, timezone)).toBe('2026-11-16')
  })
})
