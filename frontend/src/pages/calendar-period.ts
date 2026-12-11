import { addDaysYmd, wallTimeInTimezoneToUtcIso, ymdInTimezone } from '@/shared/lib/time'
import type { CalendarViewId } from '@/pages/calendar-helpers'

/** Anchor a date-only selection at noon in the zone used by the grid. */
export function calendarDateFromYmd(ymd: string, timezone: string): Date {
  const [year, month, day] = ymd.split('-').map(Number)
  return new Date(wallTimeInTimezoneToUtcIso(year, month, day, 12, 0, 0, timezone))
}

function civilDate(ymd: string) {
  return new Date(`${ymd}T12:00:00Z`)
}

export function calendarWeekStart(ymd: string) {
  const weekday = civilDate(ymd).getUTCDay()
  return addDaysYmd(ymd, -((weekday + 6) % 7))
}

export function shiftCalendarDate(anchor: Date, timezone: string, view: CalendarViewId, delta: number): Date {
  const ymd = ymdInTimezone(anchor, timezone)
  if (view === 'dayGridMonth') {
    const month = civilDate(ymd)
    const day = month.getUTCDate()
    month.setUTCMonth(month.getUTCMonth() + delta, 1)
    const last = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate()
    month.setUTCDate(Math.min(day, last))
    return calendarDateFromYmd(month.toISOString().slice(0, 10), timezone)
  }
  return calendarDateFromYmd(addDaysYmd(ymd, view === 'timeGridDay' ? delta : delta * 7), timezone)
}

export function formatCalendarPeriod(ymd: string, view: CalendarViewId) {
  const options: Intl.DateTimeFormatOptions = view === 'dayGridMonth'
    ? { month: 'long', year: 'numeric' }
    : { day: 'numeric', month: 'short' }
  const formatter = new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'UTC' })
  if (view === 'timeGridDay' || view === 'dayGridMonth') return formatter.format(civilDate(ymd))
  const start = calendarWeekStart(ymd)
  return formatter.formatRange(civilDate(start), civilDate(addDaysYmd(start, 6)))
}
