import type { CabinetFeature, CabinetKind } from '@/shared/lib/cabinet'
import { addDaysYmd, wallTimeInTimezoneToUtcIso, ymdFromLocalDate, ymdInTimezone } from '@/shared/lib/time'

export function isOwnerStartKind(kind: CabinetKind | string): boolean {
  return kind === 'salon_owner' || kind === 'chain_owner' || kind === 'salon_admin'
}

export function weekDays(anchor = new Date()): Date[] {
  const d = new Date(anchor)
  d.setHours(12, 0, 0, 0)
  const mondayOffset = (d.getDay() + 6) % 7
  const monday = new Date(d)
  monday.setDate(d.getDate() - mondayOffset)
  return Array.from({ length: 7 }, (_, i) => {
    const next = new Date(monday)
    next.setDate(monday.getDate() + i)
    return next
  })
}

/** Monday-first civil week as YMD strings in an IANA zone (salon/branch wall calendar). */
export function weekYmds(timeZone: string, anchor = new Date()): string[] {
  const todayYmd = ymdInTimezone(anchor, timeZone)
  const [y, m, d] = todayYmd.split('-').map(Number)
  let weekday = 0
  try {
    const name = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
    }).format(new Date(wallTimeInTimezoneToUtcIso(y, m, d, 12, 0, 0, timeZone)))
    weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name)
    if (weekday < 0) weekday = 0
  } catch {
    weekday = new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()
  }
  const mondayOffset = (weekday + 6) % 7
  const mondayYmd = addDaysYmd(todayYmd, -mondayOffset)
  return Array.from({ length: 7 }, (_, i) => addDaysYmd(mondayYmd, i))
}

export function dayKey(d: Date): string {
  return ymdFromLocalDate(d)
}

export function sameCalendarDay(iso: string, day: Date, timeZone?: string): boolean {
  if (timeZone) {
    return ymdInTimezone(iso, timeZone) === ymdInTimezone(day, timeZone)
  }
  const at = new Date(iso)
  return at.getFullYear() === day.getFullYear() && at.getMonth() === day.getMonth() && at.getDate() === day.getDate()
}

export function appointmentOnYmd(iso: string, ymd: string, timeZone: string): boolean {
  return ymdInTimezone(iso, timeZone) === ymd
}

export function weekdayLabelForYmd(ymd: string, timeZone: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  try {
    const instant = new Date(wallTimeInTimezoneToUtcIso(y, m, d, 12, 0, 0, timeZone))
    return new Intl.DateTimeFormat('ru-RU', { timeZone, weekday: 'short' }).format(instant).replace('.', '')
  } catch {
    return new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(new Date(Date.UTC(y, m - 1, d, 12))).replace('.', '')
  }
}

export function dayNumberForYmd(ymd: string): number {
  const day = Number(ymd.slice(8, 10))
  return Number.isFinite(day) ? day : 0
}

export function shortPersonName(name?: string | null): string {
  const raw = (name ?? '').trim()
  if (!raw) return ''
  const parts = raw.split(/\s+/)
  if (parts.length === 1) return parts[0]
  const initial = parts[1].slice(0, 1)
  return initial ? `${parts[0]} ${initial}.` : parts[0]
}

export function formatOwnerDate(d = new Date()): string {
  const today = new Date()
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()
  const rest = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
  return same ? `Сегодня · ${rest}` : rest
}

export type OwnerTile = {
  to: string
  label: string
  icon: 'staff' | 'money' | 'warehouse' | 'settings' | 'clients' | 'services' | 'calendar' | 'chat'
}

export function ownerManagementTiles(can: (feature: CabinetFeature) => boolean): OwnerTile[] {
  return managementChoices(can).slice(0, 4)
}

export function managementChoices(can: (feature: CabinetFeature) => boolean): OwnerTile[] {
  const tiles: OwnerTile[] = []
  if (can('staff')) tiles.push({ to: '/staff', label: 'Команда', icon: 'staff' })
  if (can('reports')) tiles.push({ to: '/reports', label: 'Финансы', icon: 'money' })
  if (can('cosmetics')) tiles.push({ to: '/inventory', label: 'Склад', icon: 'warehouse' })
  else if (can('pickup_orders')) tiles.push({ to: '/pickup-orders', label: 'Склад', icon: 'warehouse' })
  if (can('salon_settings')) tiles.push({ to: '/salon/settings', label: 'Настройки салона', icon: 'settings' })
  if (can('clients')) tiles.push({ to: '/clients', label: 'Клиенты', icon: 'clients' })
  if (can('services')) tiles.push({ to: '/services', label: 'Услуги', icon: 'services' })
  if (can('calendar')) tiles.push({ to: '/calendar', label: 'Календарь', icon: 'calendar' })
  tiles.push({ to: '/messages', label: 'Сообщения', icon: 'chat' })
  return tiles
}

/** Only use destinations still permitted in this work context. */
export function resolveManagementTiles(paths: unknown, choices: OwnerTile[], defaults: OwnerTile[]) {
  if (!Array.isArray(paths)) return defaults
  const byPath = new Map(choices.map(tile => [tile.to, tile]))
  const selected: OwnerTile[] = []
  for (const path of new Set(paths)) {
    const tile = byPath.get(path)
    if (tile) selected.push(tile)
    if (selected.length === 4) break
  }
  return selected.length ? selected : defaults
}

export function pendingConfirmLabel(count: number): string {
  if (count === 1) return '1 запись ждёт подтверждения'
  if (count >= 2 && count <= 4) return `${count} записи ждут подтверждения`
  return `${count} записей ждут подтверждения`
}

export function isDemoAccount(email?: string | null): boolean {
  return Boolean(email && /@demo\.local$/i.test(email))
}

export type HomeAudience = 'salon' | 'master' | 'client' | 'supplier' | 'rep' | 'admin'

export function homeAudience(kind: string): HomeAudience {
  if (kind === 'salon_owner' || kind === 'chain_owner' || kind === 'salon_admin') return 'salon'
  if (kind === 'supplier') return 'supplier'
  if (kind === 'supplier_rep') return 'rep'
  if (kind === 'platform_admin') return 'admin'
  if (kind === 'client') return 'client'
  return 'master'
}

export function homeShowsSchedule(kind: string): boolean {
  const audience = homeAudience(kind)
  return audience === 'salon' || audience === 'master' || audience === 'client'
}

export function homeTiles(kind: string, can: (feature: CabinetFeature) => boolean): OwnerTile[] {
  const audience = homeAudience(kind)
  if (kind === 'salon_admin') {
    return [
      { to: '/calendar', label: 'Календарь', icon: 'calendar' },
      { to: '/clients', label: 'Клиенты', icon: 'clients' },
      { to: '/messages', label: 'Сообщения', icon: 'chat' },
      { to: '/staff', label: 'Команда', icon: 'staff' },
    ]
  }
  if (audience === 'salon') return ownerManagementTiles(can)
  if (audience === 'client') {
    return [
      { to: '/search', label: 'Найти мастера', icon: 'staff' },
      { to: '/my-appointments', label: 'Мои записи', icon: 'calendar' },
      { to: '/consultations', label: 'Консультации', icon: 'clients' },
      { to: '/shop', label: 'Домашний уход', icon: 'warehouse' },
    ]
  }
  if (audience !== 'master') return []
  const tiles: OwnerTile[] = [{ to: '/master', label: 'Профиль мастера', icon: 'staff' }]
  if (can('clients')) tiles.push({ to: '/clients', label: 'Клиенты', icon: 'clients' })
  if (can('services')) tiles.push({ to: '/services', label: 'Услуги', icon: 'settings' })
  tiles.push({ to: '/master/statistics', label: 'Моя статистика', icon: 'money' })
  return tiles.slice(0, 4)
}

export function scheduleHeading(selected: Date, today = new Date()): string {
  const same = selected.getFullYear() === today.getFullYear()
    && selected.getMonth() === today.getMonth()
    && selected.getDate() === today.getDate()
  if (same) return 'Записи на сегодня'
  const rest = selected.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
  return `Записи · ${rest}`
}

export function scheduleHeadingYmd(selectedYmd: string, timeZone: string, todayYmd?: string): string {
  const today = todayYmd ?? ymdInTimezone(new Date(), timeZone)
  if (selectedYmd === today) return 'Записи на сегодня'
  const [y, m, d] = selectedYmd.split('-').map(Number)
  try {
    const instant = new Date(wallTimeInTimezoneToUtcIso(y, m, d, 12, 0, 0, timeZone))
    const rest = new Intl.DateTimeFormat('ru-RU', { timeZone, day: 'numeric', month: 'long' }).format(instant)
    return `Записи · ${rest}`
  } catch {
    return `Записи · ${selectedYmd}`
  }
}
