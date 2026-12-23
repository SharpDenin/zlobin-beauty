import { describe, expect, it } from 'vitest'
import { calendarBoardRange, calendarDateFromYmd, formatCalendarPeriod, shiftCalendarDate } from '@/pages/calendar-period'
import { ymdInTimezone } from '@/shared/lib/time'

describe('calendar period navigation', () => {
  const timezone = 'Asia/Krasnoyarsk'

  it('loads the entire selected month in the branch timezone, including a rolling last week', () => {
    const december = calendarBoardRange(calendarDateFromYmd('2026-12-23', timezone), timezone)
    expect(december).toEqual({ from: '2026-11-23T17:00:00.000Z', to: '2027-01-07T17:00:00.000Z' })
    expect(calendarBoardRange(calendarDateFromYmd('2026-12-31', timezone), timezone)).toEqual(december)
    expect(calendarBoardRange(new Date('2026-12-31T20:00:00Z'), timezone)).toEqual({
      from: '2026-12-24T17:00:00.000Z', to: '2027-02-07T17:00:00.000Z',
    })
  })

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

  it('keeps the selected Thursday when the seven days cross the year boundary', () => {
    const thursday = calendarDateFromYmd('2026-12-31', timezone)
    const next = shiftCalendarDate(thursday, timezone, 'timeGridWeek', 1)
    expect(ymdInTimezone(next, timezone)).toBe('2027-01-07')
    expect(shiftCalendarDate(next, timezone, 'timeGridWeek', -1)).toEqual(thursday)
    expect(formatCalendarPeriod('2026-12-31', 'timeGridWeek')).toMatch(/^31.*6\D/)
    expect(formatCalendarPeriod('2027-01-07', 'listWeek')).toMatch(/^7.*13\D/)
  })
})
