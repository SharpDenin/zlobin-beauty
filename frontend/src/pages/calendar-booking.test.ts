import { describe, expect, it } from 'vitest'
import type { BranchCard, OrgItem } from '@/shared/lib/commerce'
import { bookingClientResults, bookingStartIso, calendarSlotDate, calendarViewFromQuery, defaultBookingStart, managedBookingBranch } from './calendar-booking'
import { clampCalendarZoom } from './calendar-zoom'

describe('calendar controls', () => {
  it('combines matching cards with client accounts, excluding the master and duplicate users', () => {
    const cards = [{ user_id: 'known', display_name: 'Анна' }, { user_id: 'other', display_name: 'Ирина' }]
    const hits = ['known', 'external', 'master'].map(id => ({ id, display_name: 'Анна', roles: ['client'] }))
    const result = bookingClientResults(cards, [...hits, { id: 'rep', display_name: 'Анна', roles: ['supplier_rep'] }], 'аН', 'master')
    expect(result.map(item => item.user_id)).toEqual(['known', 'external'])
    expect(bookingClientResults([], hits, 'Анна', 'master')).toHaveLength(2)
  })

  it('clamps a pinch without reducing touch targets below the default', () => {
    expect([0.1, 1.456, 7, NaN].map(clampCalendarZoom)).toEqual([1, 1.46, 3, 1])
  })
})

const timezone = 'Asia/Krasnoyarsk'

describe('calendar booking time', () => {
  it('passes the same instant from a custom grid and from the booking form', () => {
    const iso = '2027-01-13T02:00:00.000Z'
    expect(calendarSlotDate('2027-01-13', 9 * 60, timezone)?.toISOString()).toBe(iso)
    expect(bookingStartIso('2027-01-13T09:00', timezone)).toBe(iso)
  })

  it('rejects invalid calendar dates and a time skipped by daylight saving', () => {
    expect(bookingStartIso('2027-02-29T10:00', timezone)).toBeNull()
    expect(bookingStartIso('2027-03-14T02:30', 'America/New_York')).toBeNull()
  })

  it('uses the branch date and offers the next day after closing', () => {
    const now = new Date('2027-01-12T12:45:00.000Z') // 19:45 in the branch
    const anchor = new Date('2027-01-12T18:00:00.000Z') // tomorrow in the branch
    expect(defaultBookingStart(now, timezone, 540, 1200, now)).toBe('2027-01-13T09:00')
    expect(defaultBookingStart(anchor, timezone, 600, 1200, now)).toBe('2027-01-13T10:00')
  })

  it('maps supported deep links without treating the query as a view id', () => {
    expect(calendarViewFromQuery('week')).toBe('timeGridWeek')
    expect(calendarViewFromQuery('list')).toBe('listWeek')
    expect(calendarViewFromQuery('constructor')).toBeUndefined()
    expect(calendarViewFromQuery(null)).toBeUndefined()
  })
})

describe('managed calendar booking scope', () => {
  const branch: BranchCard = {
    id: 'central', organization_id: 'salon', name: 'Филиал', city: 'Красноярск',
    address_line: '', phone: '', timezone, active: true,
  }
  const organization = { id: 'salon', name: 'Салон', type: 'salon', status: 'active' }
  const org: OrgItem = { organization, branches: [branch], roles: ['owner'] }
  const closedOrganization = { ...organization, status: 'closed' }

  it('uses active salon membership and the selected branch, not the role label', () => {
    expect(managedBookingBranch(org, branch, 'salon_owner')).toBe(branch)
    expect(managedBookingBranch({ ...org, roles: ['admin'] }, branch, 'salon_admin')).toBe(branch)
    expect(managedBookingBranch({ ...org, roles: ['master'] }, branch, 'salon_owner')).toBeNull()
    expect(managedBookingBranch(org, branch, 'client')).toBeNull()
    expect(managedBookingBranch(org, null, 'salon_owner')).toBeNull()
    expect(managedBookingBranch(org, { ...branch, id: 'elsewhere' }, 'salon_owner')).toBeNull()
    expect(managedBookingBranch(org, { ...branch, organization_id: 'other-salon' }, 'salon_owner')).toBeNull()
    expect(managedBookingBranch({ ...org, organization: closedOrganization }, branch, 'salon_owner')).toBeNull()
  })
})
