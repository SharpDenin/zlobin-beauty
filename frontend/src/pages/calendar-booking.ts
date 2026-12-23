import type { BranchCard, OrgItem } from '@/shared/lib/commerce'
import { addDaysYmd, datetimeLocalToIso, isoToDatetimeLocal, ymdInTimezone } from '@/shared/lib/time'
import { minutesToHHMM, parseHHMM, type CalendarViewId } from '@/pages/calendar-helpers'

export type BookingClient = {
  id?: string
  user_id: string
  display_name: string
  organization_id?: string
  city?: string
}

export type DirectoryHit = { id: string; display_name: string; city?: string; roles: string[] }

export function bookingClientResults(clients: BookingClient[], directory: DirectoryHit[], query: string, masterId?: string) {
  const needle = query.trim().toLocaleLowerCase('ru')
  const matches = new Map<string, BookingClient>()
  for (const client of clients) {
    if (client.user_id && client.user_id !== masterId && client.display_name?.toLocaleLowerCase('ru').includes(needle)) {
      matches.set(client.user_id, client)
    }
  }
  for (const hit of directory) {
    if (!hit.id || hit.id === masterId || !hit.display_name || !hit.roles?.includes('client')) continue
    matches.set(hit.id, { user_id: hit.id, display_name: hit.display_name, city: hit.city })
  }
  return [...matches.values()]
}

export type BookingMaster = { userId: string; name: string }

export function managesSalonBookings(org: OrgItem | null, kind: string): boolean {
  return Boolean(org && kind !== 'client' && ['salon', 'network'].includes(org.organization.type)
    && (!('status' in org.organization) || org.organization.status === 'active')
    && org.roles.some((role) => ['owner', 'admin'].includes(role.toLowerCase())))
}

export function managedBookingBranch(org: OrgItem | null, branch: BranchCard | null, kind: string) {
  if (!managesSalonBookings(org, kind) || !branch || !org?.branches.some((item) => item.id === branch.id)) return null
  if (branch.organization_id && branch.organization_id !== org.organization.id) return null
  return branch
}

const routeViews: Partial<Record<string, CalendarViewId>> = {
  day: 'timeGridDay',
  week: 'timeGridWeek',
  month: 'dayGridMonth',
  list: 'listWeek',
}

export function calendarViewFromQuery(view: string | null): CalendarViewId | undefined {
  return view && Object.hasOwn(routeViews, view) ? routeViews[view] : undefined
}

export function bookingStartIso(value: string, timezone: string): string | null {
  try {
    const iso = datetimeLocalToIso(value, timezone)
    return isoToDatetimeLocal(iso, timezone) === value ? iso : null
  } catch {
    return null
  }
}

/** Custom calendar grids pass instants, just like FullCalendar does. */
export function calendarSlotDate(day: string, minute: number, timezone: string): Date | null {
  const iso = bookingStartIso(`${day}T${minutesToHHMM(minute)}`, timezone)
  return iso ? new Date(iso) : null
}

/** Suggest a time for the toolbar; the booking API still checks actual availability. */
export function defaultBookingStart(
  date: Date,
  timezone: string,
  workStart: number,
  workEnd: number,
  now: Date = new Date(),
): string {
  const today = ymdInTimezone(now, timezone)
  const day = ymdInTimezone(date, timezone)
  if (day > today) return `${day}T${minutesToHHMM(workStart)}`
  const currentMinute = parseHHMM(isoToDatetimeLocal(now.toISOString(), timezone).slice(11)) ?? 0
  const nextMinute = Math.max(workStart, (Math.floor(currentMinute / 30) + 1) * 30)
  return nextMinute < workEnd
    ? `${today}T${minutesToHHMM(nextMinute)}`
    : `${addDaysYmd(today, 1)}T${minutesToHHMM(workStart)}`
}
