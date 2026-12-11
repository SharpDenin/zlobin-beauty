import { describe, expect, it } from 'vitest'
import { calendarDateFromYmd, calendarWeekStart, shiftCalendarDate } from '@/pages/calendar-period'
import { ymdInTimezone } from '@/shared/lib/time'

describe('calendar period navigation', () => {
  const timezone = 'Asia/Krasnoyarsk'

  it('moves to a valid day of the requested month', () => {
    const january31 = calendarDateFromYmd('2028-01-31', timezone)
    const next = shiftCalendarDate(january31, timezone, 'dayGridMonth', 1)
    expect(ymdInTimezone(next, timezone)).toBe('2028-02-29')
  })

  it('shifts day and week using the branch date, not the UTC date', () => {
    const mondayInKrasnoyarsk = new Date('2027-01-10T20:00:00Z')
    const previousDay = shiftCalendarDate(mondayInKrasnoyarsk, timezone, 'timeGridDay', -1)
    const nextWeek = shiftCalendarDate(mondayInKrasnoyarsk, timezone, 'listWeek', 1)
    expect(ymdInTimezone(previousDay, timezone)).toBe('2027-01-10')
    expect(ymdInTimezone(nextWeek, timezone)).toBe('2027-01-18')
  })

  it('starts on Monday, including weeks that cross the year boundary', () => {
    expect(calendarWeekStart('2027-01-03')).toBe('2026-12-28')
    expect(calendarWeekStart('2027-01-04')).toBe('2027-01-04')
  })
})
