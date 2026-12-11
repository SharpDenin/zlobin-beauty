import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import FullCalendar from '@fullcalendar/react'
import dayGridPlugin from '@fullcalendar/daygrid'
import timeGridPlugin from '@fullcalendar/timegrid'
import listPlugin from '@fullcalendar/list'
import interactionPlugin from '@fullcalendar/interaction'
import luxonPlugin from '@fullcalendar/luxon3'
import ruLocale from '@fullcalendar/core/locales/ru'
import type { DateSelectArg, DatesSetArg, EventClickArg, EventContentArg, EventDropArg, EventInput } from '@fullcalendar/core'
import type { EventResizeDoneArg } from '@fullcalendar/interaction'
import { apiRequest } from '@/shared/api/client'
import { hasMasterAccess, useAuth } from '@/features/auth/AuthProvider'
import { useCabinet } from '@/shared/lib/cabinet'
import { branchLabel } from '@/shared/lib/branch-label'
import { appointmentStatusLabel, statusBadgeClass } from '@/shared/lib/status'
import { datetimeLocalToIso, formatRangeInTimezone, isoToDatetimeLocal, wallTimeInTimezoneToUtcIso } from '@/shared/lib/time'
import { resolveServiceTimezone } from '@/shared/lib/service-timezone'
import { formatMoney } from '@/shared/lib/money'
import { formatUserError } from '@/shared/lib/app-error'
import { moderationError } from '@/shared/lib/moderation'
import { getCachedMediaUrl, loadMediaBlobUrl } from '@/shared/lib/mediaCache'
import { usePreference } from '@/shared/lib/preferences'
import { Hint } from '@/shared/ui/Hint'
import { Drawer } from '@/shared/ui/Drawer'
import { Modal } from '@/shared/ui/Modal'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { EmptyState } from '@/shared/ui/EmptyState'
import { toast } from '@/shared/ui/Toast'
import { TitleSuggestInput } from '@/shared/ui/TitleSuggestInput'
import {
  appointmentToneClass,
  calendarColorClass,
  calendarColorCss,
  CALENDAR_COLOR_TOKENS,
  CALENDAR_COLOR_LABELS,
  canDragAppointment,
  CALENDAR_SERVICE_OTHER,
  CALENDAR_VIEW_OPTIONS,
  countEventsOutsideRange,
  DEFAULT_DISPLAY_RANGE,
  defaultColorForCategory,
  detectHorizontalSwipe,
  normalizeCalendarViewId,
  swipeStep,
  displayRangeToSlotTimes,
  extendDisplayRangeForEvents,
  isCalendarNavMode,
  isCalendarViewId,
  isTerminalStatus,
  LONG_PRESS_MS,
  longPressMoved,
  minutesFromMidnight,
  minutesToHHMM,
  minutesToTime,
  normalizeCalendarColor,
  parseHHMM,
  prefersReducedMotion,
  rangeToDayInterval,
  staffRoleLabel,
  type CalendarNavMode,
  type CalendarViewId,
  type DisplayRange,
  validateDisplayRange,
  weekdayIndex,
  zonedYmd,
} from '@/pages/calendar-helpers'
import { CalendarAvailability } from '@/pages/CalendarAvailability'
import { CalendarMastersDay, type MasterCol } from '@/pages/CalendarMastersDay'
import { CalendarMastersWeek, weekStartFromDate } from '@/pages/CalendarMastersWeek'
import { CalendarOwnerMasterFilter } from '@/pages/CalendarOwnerMasterFilter'
import { ownerMasterIdsForBranch } from '@/pages/calendar-owner-masters'
import { CalendarMobile } from '@/pages/CalendarMobile'
import { CalendarBookingDialog } from '@/pages/CalendarBookingDialog'
import { CalendarMoveCopyDialog } from '@/pages/CalendarMoveCopyDialog'
import { RescheduleDialog } from '@/pages/RescheduleDialog'
import { ScheduleEditor, type ScheduleEditorTab } from '@/features/schedule/ScheduleEditor'
import { findCalendarScrollRoots, lockCalendarGesture } from '@/pages/calendar-event-resize'
import { TimeSelect } from '@/shared/ui/TimeSelect'
import '@/pages/calendar.css'

function parseScheduleTab(raw: string | null): ScheduleEditorTab {
  if (raw === 'exception' || raw === 'modes' || raw === 'hours') return raw
  return 'hours'
}

type Appointment = {
  id: string
  service_id?: string
  service_name: string
  status: string
  starts_at: string
  ends_at: string
  organization_id?: string
  master_user_id: string
  client_user_id: string
  branch_id: string
  location_name?: string
  location_address?: string
  location_timezone?: string
  booking_mode?: string
  visit_group_id?: string | null
  duration_minutes?: number
  price_minor?: number
  currency?: string
}

type PlannerBlock = {
  id: string
  title: string
  starts_at: string
  ends_at: string
  category: string
  color?: string
  owner_user_id?: string
}

type StaffMember = { id: string; user_id: string; role: string; status: string }
type HoursItem = { weekday: number; start_minute: number; end_minute: number }
type ExceptionItem = { id: string; day: string; is_day_off: boolean; start_minute?: number | null; end_minute?: number | null; note?: string }

type Category = { id: string; label: string; color: string; icon: string; system?: boolean }
type CalendarSelection = {
  id: string
  kind: 'appointment' | 'block'
  title: string
  category: string
  categoryId?: string
  status?: string
  statusRaw?: string
  start: Date | null
  end: Date | null
  location?: string
  master?: string
  clientName?: string
  color?: string
  serviceId?: string
  organizationId?: string
  masterUserId?: string
  visitGroupId?: string
  visitLabel?: string
  durationMinutes?: number
  priceMinor?: number
  currency?: string
  bookingMode?: string
  timezone?: string
  readonly?: boolean
  ownerUserId?: string
}

type MoveCopyState = {
  mode: 'move' | 'copy'
  multiDay?: boolean
  selection: CalendarSelection
}

type CalendarServiceOption = { id: string; label: string }

const LEGACY_CATEGORY_LABELS: Record<string, string> = {
  personal: 'Личное',
  break: 'Перерыв',
  blocked: 'Заблокировано',
  task: 'Задача',
  delivery: 'Получение / доставка',
  operational: 'Операционное',
  staff: 'Сотрудники',
  client: 'Клиент',
  salon_visit: 'Посещение салона',
}

const MASTER_CATEGORIES: Category[] = [
  { id: 'client', label: 'Клиент', color: 'primary', icon: '✦', system: true },
  { id: 'personal', label: 'Личное', color: 'neutral', icon: '●' },
  { id: 'break', label: 'Перерыв', color: 'info', icon: 'Ⅱ' },
  { id: 'blocked', label: 'Заблокировано', color: 'danger', icon: '◆' },
  { id: 'task', label: 'Задача', color: 'success', icon: '✓' },
  { id: 'delivery', label: 'Получение / доставка', color: 'teal', icon: '→' },
]

const REP_CATEGORIES: Category[] = [
  { id: 'delivery', label: 'Доставка', color: 'primary', icon: '→' },
  { id: 'salon_visit', label: 'Посещение салона', color: 'success', icon: '⌂' },
  { id: 'task', label: 'Задача', color: 'violet', icon: '✓' },
  { id: 'personal', label: 'Личное', color: 'neutral', icon: '●' },
]

const ADMIN_CATEGORIES: Category[] = [
  { id: 'client', label: 'Запись клиента', color: 'primary', icon: '✦', system: true },
  { id: 'task', label: 'Задача', color: 'success', icon: '✓' },
  { id: 'operational', label: 'Операционное', color: 'warning', icon: '◆' },
  { id: 'staff', label: 'Сотрудники', color: 'violet', icon: '◎' },
]

function categoriesFor(kind: string): Category[] {
  if (kind === 'supplier_rep') return REP_CATEGORIES
  if (kind === 'salon_admin' || kind === 'salon_owner' || kind === 'chain_owner') return ADMIN_CATEGORIES
  return MASTER_CATEGORIES
}

function eventCard(info: EventContentArg) {
  const status = String(info.event.extendedProps.statusLabel ?? '')
  const client = String(info.event.extendedProps.clientName ?? '')
  const visit = String(info.event.extendedProps.visitLabel ?? '')
  const secondary = String(info.event.extendedProps.secondary ?? '')
  return (
    <div className="calendar-event-card">
      <div className="calendar-event-time">{info.timeText}</div>
      <strong>{info.event.title}</strong>
      {client ? <span className="calendar-event-client">{client}</span> : null}
      <div className="calendar-event-meta">
        {status ? <span>{status}</span> : null}
        {secondary ? <span>{secondary}</span> : null}
      </div>
      {visit ? <span className="calendar-event-visit">{visit}</span> : null}
    </div>
  )
}

function useCompactCalendar() {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 599px)').matches : true,
  )
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 599px)')
    const onChange = () => setCompact(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    window.addEventListener('resize', onChange)
    return () => {
      mq.removeEventListener('change', onChange)
      window.removeEventListener('resize', onChange)
    }
  }, [])
  return compact
}

function initialRange() {
  const start = new Date()
  start.setDate(start.getDate() - 7)
  const end = new Date()
  end.setDate(end.getDate() + 45)
  return { from: start.toISOString(), to: end.toISOString() }
}

type SheetAction = 'empty' | 'event' | null

export function CalendarPage({ embedded = false, overlayRepId }: { embedded?: boolean; overlayRepId?: string }) {
  const { accessToken, user } = useAuth()
  const cabinet = useCabinet()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const qc = useQueryClient()
  const calendarRef = useRef<FullCalendar | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const scrollPreserve = useRef<number | null>(null)
  const swipeStart = useRef<{ x: number; y: number; id: number; t: number; blocked: boolean } | null>(null)
  const interacting = useRef(false)
  const fcGestureUnlock = useRef<(() => void) | null>(null)
  const suppressSelect = useRef(false)
  const suppressEventClick = useRef(false)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const compact = useCompactCalendar()
  const wasCompact = useRef(compact)
  const isRepPlanner = cabinet.kind === 'supplier_rep' || Boolean(overlayRepId)
  const readOnlyOverlay = Boolean(overlayRepId)
  const basePalette = isRepPlanner ? REP_CATEGORIES : categoriesFor(cabinet.kind)
  const ownerMode = ['salon_owner', 'chain_owner', 'salon_admin'].includes(cabinet.kind)
  const orgID = cabinet.selectedOrg?.organization.id
  const salonBranches = cabinet.selectedOrg?.branches ?? []
  const salonBranchKey = salonBranches.map((b) => b.id).join(',')

  const viewPrefKey = embedded
    ? 'calendar.view.embedded'
    : compact
      ? 'calendar.view.mobile'
      : 'calendar.view.desktop'
  const defaultView: CalendarViewId = compact ? 'timeGridDay' : 'timeGridWeek'
  const [savedView, setSavedView] = usePreference<string>(viewPrefKey, defaultView)
  const [displayRangePref, setDisplayRangePref] = usePreference<DisplayRange>('calendar.displayRange', DEFAULT_DISPLAY_RANGE)
  const [rememberedInterval, setRememberedInterval] = usePreference<DisplayRange | null>('calendar.rememberedInterval', null)
  const [navModePref, setNavModePref] = usePreference<CalendarNavMode>('calendar.navMode', 'buttons')
  const navMode: CalendarNavMode = isCalendarNavMode(navModePref) ? navModePref : 'buttons'
  const [rangeDraft, setRangeDraft] = useState<DisplayRange>(displayRangePref)
  const [rangeError, setRangeError] = useState<string | null>(null)
  const schedulePanelOpen = !embedded && searchParams.get('panel') === 'schedule'
  const scheduleTab = parseScheduleTab(searchParams.get('tab'))
  const scheduleStartQ = searchParams.get('start')
  const scheduleEndQ = searchParams.get('end')

  const [range, setRange] = useState(initialRange)
  const [currentView, setCurrentView] = useState<CalendarViewId>(() => normalizeCalendarViewId(savedView, defaultView))
  const [selectedDate, setSelectedDate] = useState(() => new Date())
  const selectedDateRef = useRef(selectedDate)
  selectedDateRef.current = selectedDate
  const [error, setError] = useState<unknown>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [bookingSlot, setBookingSlot] = useState<Date | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [selected, setSelected] = useState<CalendarSelection | null>(null)
  const [rescheduleOpen, setRescheduleOpen] = useState(false)
  const [pendingApptDrop, setPendingApptDrop] = useState<{
    id: string
    start: Date
    end: Date
    timezone?: string
    revert: () => void
  } | null>(null)
  const [pendingInterval, setPendingInterval] = useState<{ start: Date; end: Date } | null>(null)
  const [pendingDayOff, setPendingDayOff] = useState(false)
  const [moving, setMoving] = useState(false)
  const [masterFilter, setMasterFilter] = useState('')
  /** Owner multi-select: null = all branch masters. Isolated from masterFilter (master calendar). */
  const [ownerMasterIds, setOwnerMasterIds] = useState<string[] | null>(null)
  const [branchFilter, setBranchFilter] = useState('')
  const [blockTitle, setBlockTitle] = useState('Личное время')
  const [blockCat, setBlockCat] = useState(isRepPlanner ? (basePalette.find((c) => !c.system)?.id ?? 'personal') : CALENDAR_SERVICE_OTHER)
  const [createOwnerUserId, setCreateOwnerUserId] = useState('')
  const [moveCopy, setMoveCopy] = useState<MoveCopyState | null>(null)
  const [moveCopyBusy, setMoveCopyBusy] = useState(false)
  const [blockStart, setBlockStart] = useState('')
  const [blockEnd, setBlockEnd] = useState('')
  const [blockColor, setBlockColor] = useState('success')
  const [sheet, setSheet] = useState<SheetAction>(null)
  const [sheetSlot, setSheetSlot] = useState<Date | null>(null)
  const [swipeFlash, setSwipeFlash] = useState(false)
  const [intervalMode, setIntervalMode] = useState(false)
  const [intervalStartMin, setIntervalStartMin] = useState<number | null>(null)
  const [intervalEndMin, setIntervalEndMin] = useState<number | null>(null)
  const scrolledOnce = useRef(false)

  useEffect(() => {
    return () => {
      fcGestureUnlock.current?.()
      fcGestureUnlock.current = null
    }
  }, [])

  /**
   * FullCalendar fires eventDragStart only after touch long-press (500ms) or mouse
   * minDistance (16px). Scroll during that wait is intentional (cancels the gesture).
   * Resize handles are an explicit intent — lock immediately on pointerdown so the
   * first move cannot scroll the grid before eventResizeStart.
   */
  useEffect(() => {
    const root = wrapRef.current
    if (!root || embedded || readOnlyOverlay) return

    let armedPointerId: number | null = null

    const unlockIfArmedOnly = () => {
      // If FC never promoted to resize/drag start, drop the early lock.
      if (armedPointerId == null) return
      if (interacting.current) {
        armedPointerId = null
        return
      }
      fcGestureUnlock.current?.()
      fcGestureUnlock.current = null
      armedPointerId = null
    }

    const onDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (!target?.closest('.fc-event-resizer')) return
      armedPointerId = event.pointerId
      fcGestureUnlock.current?.()
      fcGestureUnlock.current = lockCalendarGesture(findCalendarScrollRoots(wrapRef.current))
      document.body.dataset.calGestureLockSource = 'fc-resizer-pointerdown'
    }

    const onUp = (event: PointerEvent) => {
      if (armedPointerId != null && event.pointerId === armedPointerId) {
        // Defer one frame so eventResizeStart can flip interacting.current first.
        window.requestAnimationFrame(unlockIfArmedOnly)
      }
    }

    root.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      root.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
      unlockIfArmedOnly()
    }
  }, [embedded, readOnlyOverlay, compact, currentView])

  const selectedBranch = salonBranches.find((b) => b.id === branchFilter) ?? salonBranches[0]
  const salonTimezone = resolveServiceTimezone(selectedBranch?.timezone, selectedBranch?.city || (compact ? user?.city : undefined))

  const effectiveRange = useMemo(() => {
    const validated = validateDisplayRange(displayRangePref.from, displayRangePref.to)
    return validated.ok ? validated.value : DEFAULT_DISPLAY_RANGE
  }, [displayRangePref])

  useEffect(() => {
    setRangeDraft(displayRangePref)
  }, [displayRangePref])

  useEffect(() => {
    if (wasCompact.current === compact) return
    wasCompact.current = compact
    // Keep the chosen view across breakpoints (day / week / month / list).
    queueMicrotask(() => {
      if (compact && (currentView === 'timeGridDay' || currentView === 'dayGridMonth')) return
      calendarRef.current?.getApi().changeView(currentView)
    })
  }, [compact, currentView])

  useEffect(() => {
    const normalized = normalizeCalendarViewId(savedView, defaultView)
    if (normalized === currentView) return
    setCurrentView(normalized)
    if (!(compact && (normalized === 'dayGridMonth' || normalized === 'timeGridDay'))) {
      calendarRef.current?.getApi().changeView(normalized)
    }
    // hydrate from preference when it arrives / changes externally
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedView, defaultView])

  useEffect(() => {
    const el = toolbarRef.current
    if (!el) return
    const apply = () => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      el.parentElement?.style.setProperty('--cal-toolbar-h', `${h}px`)
    }
    apply()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [embedded, compact, currentView, ownerMode, settingsOpen])

  useEffect(() => {
    setMasterFilter('')
    setOwnerMasterIds(null)
    const fromCabinet = cabinet.selectedBranch?.id ?? ''
    if (fromCabinet) {
      setBranchFilter(fromCabinet)
      return
    }
    // Single-branch salon: use the only branch (not an arbitrary pick among many).
    const branches = cabinet.selectedOrg?.branches ?? []
    if (branches.length === 1) {
      setBranchFilter(branches[0].id)
      return
    }
    setBranchFilter('')
  }, [orgID, cabinet.selectedBranch?.id, salonBranchKey, cabinet.selectedOrg?.branches])

  const dashboard = useQuery({
    queryKey: ['me-dashboard'],
    queryFn: () => apiRequest<{ widgets: unknown }>('/v1/me/dashboard', { token: accessToken }),
    enabled: Boolean(accessToken),
  })
  const rawWidgets = Array.isArray(dashboard.data?.widgets) ? dashboard.data.widgets as Array<Record<string, unknown>> : []
  const savedColors = (rawWidgets.find((x) => x.id === 'calendar_colors')?.colors ?? {}) as Record<string, string>
  const palette = useMemo(
    () =>
      isRepPlanner
        ? basePalette.map((c) => ({
          ...c,
          color: c.system ? c.color : normalizeCalendarColor(savedColors[c.id] || c.color, c.id),
        }))
        : [],
    [basePalette, savedColors, isRepPlanner],
  )

  const calendarServices = useQuery({
    queryKey: ['calendar-block-services', ownerMode, masterFilter, orgID],
    queryFn: async () => {
      if (ownerMode && masterFilter) {
        const res = await apiRequest<{ services: Array<{ id: string; name: string }> }>(`/v1/masters/${masterFilter}`, { token: accessToken })
        return res.services ?? []
      }
      if (ownerMode && orgID) {
        // Salon-wide day board: org published catalog (not a fake shared taxonomy).
        const res = await apiRequest<{ items: Array<{ id: string; name: string }> }>(
          `/v1/services?organization_id=${encodeURIComponent(orgID)}`,
          { token: accessToken },
        )
        return (res.items ?? []).map((s) => ({ id: s.id, name: s.name }))
      }
      const res = await apiRequest<{ services: Array<{ id: string; name: string }> }>('/v1/me/master', { token: accessToken })
      return res.services ?? []
    },
    enabled: Boolean(accessToken) && !isRepPlanner,
    placeholderData: keepPreviousData,
  })

  const serviceOptions: CalendarServiceOption[] = useMemo(() => {
    if (isRepPlanner) return []
    const list = (calendarServices.data ?? []).map((s) => ({ id: s.id, label: s.name }))
    return [...list, { id: CALENDAR_SERVICE_OTHER, label: 'Прочее' }]
  }, [calendarServices.data, isRepPlanner])

  const workModes = useQuery({
    queryKey: ['calendar-work-modes', ownerMode, orgID, range.from, range.to, masterFilter],
    queryFn: () => {
      const qs = new URLSearchParams({ from: range.from, to: range.to })
      if (ownerMode && orgID) qs.set('organization_id', orgID)
      if (masterFilter) qs.set('master_user_id', masterFilter)
      return apiRequest<{ items: Array<{ id: string; mode: string; mode_label: string; starts_at: string; ends_at: string; location_label?: string; master_user_id: string }> }>(
        `/v1/calendar/work-mode-intervals?${qs.toString()}`,
        { token: accessToken },
      )
    },
    enabled: Boolean(accessToken),
    placeholderData: keepPreviousData,
  })

  const appointments = useQuery({
    queryKey: ['calendar-appointments', ownerMode, orgID, branchFilter, range.from, range.to],
    queryFn: () => {
      if (!ownerMode) {
        return apiRequest<{ items: Appointment[] }>(
          `/v1/appointments/mine?role=master&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`,
          { token: accessToken },
        )
      }
      const qs = new URLSearchParams({
        organization_id: String(orgID),
        from: range.from,
        to: range.to,
      })
      if (branchFilter) qs.set('branch_id', branchFilter)
      return apiRequest<{ items: Appointment[] }>(
        `/v1/calendar/appointments?${qs.toString()}`,
        { token: accessToken },
      )
    },
    enabled: Boolean(accessToken && (!ownerMode || orgID)) && cabinet.kind !== 'supplier_rep',
    // Owner branch switches must not briefly paint the previous branch's appointments.
    placeholderData: ownerMode ? undefined : keepPreviousData,
  })

  const blocks = useQuery({
    queryKey: ['planner-blocks', range.from, range.to, ownerMode ? orgID : ''],
    queryFn: () => apiRequest<{ items: PlannerBlock[] }>(
      `/v1/planner/blocks?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}${ownerMode && orgID ? `&organization_id=${orgID}` : ''}`,
      { token: accessToken },
    ),
    enabled: Boolean(accessToken && (!ownerMode || orgID)),
    placeholderData: keepPreviousData,
  })
  const fieldTasks = useQuery({
    queryKey: ['planner-field-tasks', orgID, overlayRepId],
    queryFn: () => {
      const qs = overlayRepId ? `representative_id=${overlayRepId}` : ''
      return apiRequest<{ items: Array<{ id: string; title: string; due_at?: string; planner_category?: string; kind?: string; status: string }> }>(
        `/v1/organizations/${orgID}/tasks${qs ? `?${qs}` : ''}`,
        { token: accessToken },
      )
    },
    enabled: Boolean(accessToken && orgID && (cabinet.kind === 'supplier_rep' || cabinet.kind === 'supplier' || Boolean(overlayRepId))),
  })

  const staff = useQuery({
    queryKey: ['calendar-staff', orgID],
    queryFn: () => apiRequest<{ items: StaffMember[] }>(`/v1/organizations/${orgID}/staff`, { token: accessToken }),
    enabled: Boolean(accessToken && ownerMode && orgID),
  })

  const clients = useQuery({
    queryKey: ['calendar-clients', orgID],
    queryFn: () =>
      apiRequest<{ items: Array<{ user_id: string; display_name: string }> }>(
        `/v1/clients/mine${orgID ? `?organization_id=${orgID}` : ''}`,
        { token: accessToken },
      ),
    enabled: Boolean(accessToken) && cabinet.kind !== 'supplier_rep',
  })

  const hoursMaster = masterFilter || user?.id || ''
  const hours = useQuery({
    queryKey: ['calendar-hours', orgID, hoursMaster],
    queryFn: () => apiRequest<{ items: HoursItem[] }>(
      ownerMode && hoursMaster && hoursMaster !== user?.id
        ? `/v1/calendar/working-hours?organization_id=${orgID}&master_user_id=${hoursMaster}`
        : '/v1/me/working-hours',
      { token: accessToken },
    ),
    enabled: Boolean(accessToken),
  })
  const exceptions = useQuery({
    queryKey: ['calendar-exceptions', orgID, hoursMaster, range.from, range.to],
    queryFn: () => {
      const fromDay = range.from.slice(0, 10)
      const toDay = range.to.slice(0, 10)
      const qs = ownerMode && hoursMaster && hoursMaster !== user?.id
        ? `/v1/calendar/schedule-exceptions?organization_id=${orgID}&master_user_id=${hoursMaster}&from=${fromDay}&to=${toDay}`
        : `/v1/me/schedule-exceptions?from=${fromDay}&to=${toDay}`
      return apiRequest<{ items: ExceptionItem[] }>(qs, { token: accessToken })
    },
    enabled: Boolean(accessToken),
    placeholderData: keepPreviousData,
  })

  const staffMasters = useMemo(
    () => (staff.data?.items ?? []).filter((m) => m.status === 'active' && m.role === 'master'),
    [staff.data],
  )
  const masterIDs = useMemo(() => {
    const fromAppts = (appointments.data?.items ?? []).map((a) => a.master_user_id)
    const fromStaff = staffMasters.map((m) => m.user_id)
    return [...new Set([...fromStaff, ...fromAppts].filter(Boolean))].sort()
  }, [appointments.data, staffMasters])

  const masters = useQuery({
    queryKey: ['calendar-master-names', masterIDs.join(',')],
    queryFn: async () => {
      const entries = await Promise.all(masterIDs.map(async (id) => {
        try {
          const res = await apiRequest<{ master: { display_name: string; photo_media_id?: string | null; branch_id?: string | null } }>(`/v1/masters/${id}`, { token: accessToken })
          let photoUrl: string | null = null
          const photoId = res.master.photo_media_id
          if (photoId) {
            photoUrl = getCachedMediaUrl(photoId) ?? (await loadMediaBlobUrl(photoId))
          }
          return [id, {
            name: res.master.display_name,
            photoUrl,
            branchId: res.master.branch_id ? String(res.master.branch_id) : '',
          }] as const
        } catch {
          const member = staffMasters.find((m) => m.user_id === id)
          return [id, { name: staffRoleLabel(member?.role), photoUrl: null, branchId: '' }] as const
        }
      }))
      return Object.fromEntries(entries) as Record<string, { name: string; photoUrl: string | null; branchId: string }>
    },
    enabled: masterIDs.length > 0,
  })

  const branchByMaster = useMemo(() => {
    const map: Record<string, string> = {}
    for (const [id, info] of Object.entries(masters.data ?? {})) {
      if (info.branchId) map[id] = info.branchId
    }
    return map
  }, [masters.data])

  const branchMasterCols = useMemo((): MasterCol[] => {
    // Staff masters first, then any masters who already have appointments in range (no duplicates).
    const orderedIds = [...new Set([...staffMasters.map((m) => m.user_id), ...masterIDs].filter(Boolean))]
    if (!ownerMode) {
      return orderedIds.map((id) => {
        const member = staffMasters.find((m) => m.user_id === id)
        return {
          userId: id,
          name: masters.data?.[id]?.name ?? staffRoleLabel(member?.role ?? 'master'),
          photoUrl: masters.data?.[id]?.photoUrl ?? null,
        }
      })
    }
    // Owner Day/Week: only profiles with explicit branch_id === selected branch.
    // Unknown / unloaded branch_id are excluded (no temporary cross-branch leak).
    const scopedIds = branchFilter
      ? ownerMasterIdsForBranch(orderedIds, branchFilter, branchByMaster)
      : []
    return scopedIds.map((id) => {
      const member = staffMasters.find((m) => m.user_id === id)
      return {
        userId: id,
        name: masters.data?.[id]?.name ?? staffRoleLabel(member?.role ?? 'master'),
        photoUrl: masters.data?.[id]?.photoUrl ?? null,
      }
    })
  }, [staffMasters, masterIDs, masters.data, ownerMode, branchFilter, branchByMaster])

  /** Columns after owner multi-filter (null = all). */
  const masterCols = useMemo((): MasterCol[] => {
    if (!ownerMode || ownerMasterIds == null) return branchMasterCols
    const allow = new Set(ownerMasterIds)
    return branchMasterCols.filter((m) => allow.has(m.userId))
  }, [ownerMode, ownerMasterIds, branchMasterCols])

  // Drop owner filter ids that are no longer in the selected branch (keep explicit arrays; do not collapse to «Все»).
  useEffect(() => {
    if (!ownerMode || ownerMasterIds == null) return
    const allowed = new Set(branchMasterCols.map((m) => m.userId))
    const next = ownerMasterIds.filter((id) => allowed.has(id))
    if (next.length === ownerMasterIds.length) return
    setOwnerMasterIds(next)
  }, [ownerMode, ownerMasterIds, branchMasterCols])

  // Drive schedule/hours single-master targeting from owner multi-filter when exactly one is selected.
  useEffect(() => {
    if (!ownerMode) return
    if (ownerMasterIds != null && ownerMasterIds.length === 1) {
      setMasterFilter(ownerMasterIds[0])
      return
    }
    setMasterFilter('')
  }, [ownerMode, ownerMasterIds])

  function category(id: string): Category {
    if (isRepPlanner) {
      return palette.find((c) => c.id === id) ?? { id, label: id, color: 'neutral', icon: '•' }
    }
    const svc = serviceOptions.find((s) => s.id === id)
    if (svc) {
      const colorKey = id === CALENDAR_SERVICE_OTHER ? 'task' : 'personal'
      return { id, label: svc.label, color: defaultColorForCategory(colorKey), icon: '•' }
    }
    const legacy = LEGACY_CATEGORY_LABELS[id]
    if (legacy) {
      return { id, label: legacy, color: defaultColorForCategory(id), icon: '•' }
    }
    return { id, label: id, color: defaultColorForCategory('task'), icon: '•' }
  }

  const businessHours = useMemo(() => {
    const items = hours.data?.items ?? []
    if (items.length === 0) return { daysOfWeek: [1, 2, 3, 4, 5, 6, 0], startTime: '08:00', endTime: '22:00' }
    return items.map((h) => ({
      daysOfWeek: [h.weekday],
      startTime: minutesToTime(h.start_minute),
      endTime: minutesToTime(h.end_minute),
    }))
  }, [hours.data])

  const visitNames = useMemo(() => {
    const map = new Map<string, Array<{ name: string; start: string }>>()
    for (const a of appointments.data?.items ?? []) {
      const gid = a.visit_group_id?.trim()
      if (!gid) continue
      const list = map.get(gid) ?? []
      list.push({ name: a.service_name, start: a.starts_at })
      map.set(gid, list)
    }
    const labels = new Map<string, string[]>()
    for (const [gid, list] of map) {
      labels.set(
        gid,
        [...list].sort((a, b) => a.start.localeCompare(b.start)).map((x) => x.name),
      )
    }
    return labels
  }, [appointments.data])

  const clientNames = useMemo(() => {
    const map: Record<string, string> = {}
    for (const c of clients.data?.items ?? []) {
      if (c.user_id) map[c.user_id] = c.display_name
    }
    return map
  }, [clients.data])

  const events: EventInput[] = useMemo(() => {
    const out: EventInput[] = []
    const ownerAllow = ownerMode && ownerMasterIds != null ? new Set(ownerMasterIds) : null
    function masterAllowed(userId: string | undefined | null) {
      if (!userId) return true
      if (ownerMode) {
        if (ownerAllow && !ownerAllow.has(userId)) return false
        return true
      }
      if (masterFilter && userId !== masterFilter) return false
      return true
    }
    for (const a of appointments.data?.items ?? []) {
      if (branchFilter && a.branch_id !== branchFilter) continue
      if (!masterAllowed(a.master_user_id)) continue
      const masterName = masters.data?.[a.master_user_id]?.name ?? staffRoleLabel('master')
      const clientName = clientNames[a.client_user_id] || ''
      const terminal = isTerminalStatus(a.status)
      const own = !readOnlyOverlay && (a.master_user_id === user?.id || ownerMode)
      const canMove = own && canDragAppointment(a.status, a.booking_mode)
      const group = a.visit_group_id ? visitNames.get(a.visit_group_id) ?? [] : []
      const visitLabel = group.length > 1 ? group.join(' затем ') : ''
      out.push({
        id: `appt:${a.id}`,
        title: a.service_name,
        start: a.starts_at,
        end: a.ends_at,
        backgroundColor: 'transparent',
        borderColor: 'transparent',
        editable: canMove,
        startEditable: canMove,
        durationEditable: canMove,
        classNames: [appointmentToneClass(a.status), visitLabel ? 'is-visit' : '', !canMove ? 'is-readonly' : ''].filter(Boolean),
        extendedProps: {
          kind: 'appointment',
          category: 'client',
          categoryLabel: 'Клиент',
          status: a.status,
          statusLabel: appointmentStatusLabel(a.status),
          secondary: [masterName, a.location_name].filter(Boolean).join(' · '),
          location: [a.location_name, a.location_address].filter(Boolean).join(', '),
          master: masterName,
          clientName,
          serviceId: a.service_id,
          organizationId: a.organization_id,
          masterUserId: a.master_user_id,
          visitGroupId: a.visit_group_id,
          visitLabel,
          durationMinutes: a.duration_minutes,
          priceMinor: a.price_minor,
          currency: a.currency,
          bookingMode: a.booking_mode,
          timezone: a.location_timezone,
          terminal,
          readonly: !canMove,
        },
      })
    }
    for (const b of blocks.data?.items ?? []) {
      const cat = category(b.category || CALENDAR_SERVICE_OTHER)
      if (!masterAllowed(b.owner_user_id)) continue
      const colorId = normalizeCalendarColor(b.color || cat.color, cat.id)
      const colorCss = calendarColorCss(colorId, cat.id)
      const colorClass = calendarColorClass(colorId, cat.id)
      const own = !readOnlyOverlay && (!b.owner_user_id || b.owner_user_id === user?.id || ownerMode)
      out.push({
        id: `block:${b.id}`,
        title: b.title,
        start: b.starts_at,
        end: b.ends_at,
        // Transparent fill — calendar.css paints token tints via --cal-event-accent.
        backgroundColor: 'transparent',
        borderColor: colorCss,
        editable: own,
        startEditable: own,
        durationEditable: own,
        classNames: ['is-planner-block', colorClass, own ? '' : 'is-readonly'].filter(Boolean),
        extendedProps: {
          kind: 'block',
          category: cat.id,
          categoryLabel: cat.label,
          icon: cat.icon,
          color: colorId,
          colorCss,
          ownerUserId: b.owner_user_id,
          masterUserId: b.owner_user_id,
          readonly: !own,
        },
      })
    }
    for (const t of fieldTasks.data?.items ?? []) {
      if (!t.due_at) continue
      const catId = t.planner_category || (t.kind === 'salon_visit' || t.kind === 'commercial_visit' ? 'salon_visit' : t.kind === 'delivery_support' ? 'delivery' : 'task')
      const cat = category(catId)
      const colorId = normalizeCalendarColor(cat.color, cat.id)
      const start = new Date(t.due_at)
      out.push({
        id: `task:${t.id}`,
        title: t.title,
        start: start.toISOString(),
        end: new Date(start.getTime() + 45 * 60 * 1000).toISOString(),
        backgroundColor: 'transparent',
        borderColor: 'transparent',
        editable: false,
        classNames: ['is-planner-block', calendarColorClass(colorId, cat.id), 'is-readonly'],
        extendedProps: {
          kind: 'block',
          category: cat.id,
          categoryLabel: cat.label,
          icon: cat.icon,
          status: t.status,
          statusLabel: t.status,
          color: colorId,
          colorCss: calendarColorCss(colorId, cat.id),
          readonly: true,
        },
      })
    }
    for (const ex of exceptions.data?.items ?? []) {
      if (ex.is_day_off) {
        out.push({
          id: `off:${ex.id}`,
          title: ex.note || 'Выходной',
          start: ex.day,
          allDay: true,
          display: 'background',
          backgroundColor: 'var(--color-danger-soft)',
          editable: false,
        })
      }
    }
    for (const w of workModes.data?.items ?? []) {
      if (!masterAllowed(w.master_user_id)) continue
      out.push({
        id: `mode:${w.id}`,
        title: `${w.mode_label}${w.location_label ? ` · ${w.location_label}` : ''}`,
        start: w.starts_at,
        end: w.ends_at,
        backgroundColor: 'var(--color-primary-muted)',
        borderColor: 'var(--color-primary)',
        editable: false,
        classNames: ['is-work-mode', 'is-readonly'],
        extendedProps: {
          kind: 'work-mode',
          category: w.mode,
          categoryLabel: w.mode_label,
          location: w.location_label,
          readonly: true,
        },
      })
    }
    return out
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appointments.data, blocks.data, fieldTasks.data, exceptions.data, workModes.data, masterFilter, ownerMasterIds, branchFilter, masters.data, palette, serviceOptions, clientNames, visitNames, readOnlyOverlay, user?.id, ownerMode, isRepPlanner])

  const visibleEventMinutes = useMemo(() => {
    const fromMs = new Date(range.from).getTime()
    const toMs = new Date(range.to).getTime()
    return events
      .filter((e) => e.start && e.display !== 'background' && e.extendedProps?.kind !== 'work-mode')
      .filter((e) => {
        const t = new Date(String(e.start)).getTime()
        return t >= fromMs && t < toMs
      })
      .flatMap((e) => {
        const start = minutesFromMidnight(new Date(String(e.start)), salonTimezone)
        const end = e.end ? minutesFromMidnight(new Date(String(e.end)), salonTimezone) : start + 30
        return [start, end]
      })
  }, [events, range.from, range.to, salonTimezone])

  const appliedRange = useMemo(
    () => extendDisplayRangeForEvents(effectiveRange, visibleEventMinutes),
    [effectiveRange, visibleEventMinutes],
  )
  const { slotMinTime, slotMaxTime, fromMin, toMin } = displayRangeToSlotTimes(appliedRange)
  const baseFrom = parseHHMM(effectiveRange.from) ?? fromMin
  const baseTo = parseHHMM(effectiveRange.to) ?? toMin
  const outsideCounts = countEventsOutsideRange(
    visibleEventMinutes.filter((_, i) => i % 2 === 0),
    baseFrom,
    baseTo,
  )
  const rangeExtendedHint =
    appliedRange.from !== effectiveRange.from || appliedRange.to !== effectiveRange.to
      ? `Диапазон расширен: ${outsideCounts.earlier} раньше, ${outsideCounts.later} позже`
      : null

  const createBlock = useMutation({
    mutationFn: () => apiRequest('/v1/planner/blocks', {
      token: accessToken,
      body: {
        title: blockTitle.trim() || 'Событие',
        category: blockCat,
        starts_at: datetimeLocalToIso(blockStart, salonTimezone),
        ends_at: datetimeLocalToIso(blockEnd, salonTimezone),
        timezone: salonTimezone,
        color: normalizeCalendarColor(blockColor || category(blockCat).color, blockCat),
        organization_id: orgID,
        owner_user_id: ownerMode ? (createOwnerUserId || masterFilter || undefined) : undefined,
      },
    }),
    onSuccess: async () => {
      setEditorOpen(false)
      setCreateOwnerUserId('')
      toast.success('Событие добавлено в календарь')
      setError(null)
      await qc.invalidateQueries({ queryKey: ['planner-blocks'] })
    },
    onError: (e) => {
      setError(e)
      toast.error(formatUserError(e, 'Не удалось создать событие'))
    },
  })

  const saveBlock = useMutation({
    mutationFn: () => {
      if (!selected || selected.kind !== 'block') throw new Error('no block')
      return apiRequest(`/v1/planner/blocks/${selected.id.slice(6)}`, {
        method: 'PATCH',
        token: accessToken,
        body: {
          title: blockTitle.trim() || selected.title,
          category: blockCat,
          color: normalizeCalendarColor(blockColor || category(blockCat).color, blockCat),
          starts_at: datetimeLocalToIso(blockStart, salonTimezone),
          ends_at: datetimeLocalToIso(blockEnd, salonTimezone),
        },
      })
    },
    onSuccess: async () => {
      setSelected(null)
      toast.success('Событие обновлено')
      await qc.invalidateQueries({ queryKey: ['planner-blocks'] })
    },
    onError: (e) => {
      setError(e)
      toast.error(formatUserError(e, 'Не удалось сохранить событие'))
    },
  })

  const removeBlock = useMutation({
    mutationFn: (id: string) => apiRequest(`/v1/planner/blocks/${id}`, { method: 'DELETE', token: accessToken }),
    onSuccess: async () => {
      setSelected(null)
      toast.success('Событие удалено')
      setError(null)
      await qc.invalidateQueries({ queryKey: ['planner-blocks'] })
    },
    onError: (e) => {
      setError(e)
      toast.error(formatUserError(e, 'Не удалось удалить событие'))
    },
  })

  const saveWorkInterval = useMutation({
    mutationFn: async (payload: { start: Date; end: Date; isDayOff?: boolean }) => {
      const interval = rangeToDayInterval(payload.start, payload.end, salonTimezone)
      if (!interval) throw new Error('Интервал должен укладываться в один день')
      const isDayOff = Boolean(payload.isDayOff)
      const body = {
        items: [{
          day: interval.day,
          is_day_off: isDayOff,
          start_minute: isDayOff ? null : interval.start_minute,
          end_minute: isDayOff ? null : interval.end_minute,
          note: isDayOff ? 'Выходной' : 'Рабочий интервал',
        }],
      }
      if (ownerMode && orgID && masterFilter && masterFilter !== user?.id) {
        return apiRequest(
          `/v1/calendar/schedule-exceptions?organization_id=${orgID}&master_user_id=${masterFilter}`,
          { method: 'PUT', token: accessToken, body },
        )
      }
      return apiRequest('/v1/me/schedule-exceptions', { method: 'PUT', token: accessToken, body })
    },
    onSuccess: async (_data, variables) => {
      const interval = rangeToDayInterval(variables.start, variables.end, salonTimezone)
      if (interval && !variables.isDayOff) {
        setRememberedInterval({
          from: minutesToHHMM(interval.start_minute),
          to: minutesToHHMM(interval.end_minute),
        })
      }
      const msg = variables.isDayOff ? 'Выходной сохранён' : 'Рабочий интервал сохранён'
      toast.success(msg)
      setIntervalMode(false)
      setIntervalStartMin(null)
      setIntervalEndMin(null)
      setPendingInterval(null)
      setPendingDayOff(false)
      await qc.invalidateQueries({ queryKey: ['calendar-exceptions'] })
    },
    onError: (e) => {
      setError(e)
      toast.error(formatUserError(e, 'Не удалось сохранить интервал'))
    },
  })

  function resetIntervalSelection() {
    setIntervalMode(false)
    setIntervalStartMin(null)
    setIntervalEndMin(null)
    setPendingInterval(null)
  }

  function onMobileIntervalSlot(slotMin: number) {
    if (intervalStartMin == null) {
      setIntervalStartMin(slotMin)
      setIntervalEndMin(null)
      return
    }
    if (intervalEndMin == null) {
      setIntervalEndMin(slotMin)
      return
    }
    setIntervalStartMin(slotMin)
    setIntervalEndMin(null)
  }

  function confirmMobileInterval() {
    if (intervalStartMin == null || intervalEndMin == null) return
    const startMin = Math.min(intervalStartMin, intervalEndMin)
    const endMin = Math.max(intervalStartMin, intervalEndMin) + 30
    const ymd = zonedYmd(selectedDate, salonTimezone)
    const [y, mo, d] = ymd.split('-').map(Number)
    try {
      const startIso = wallTimeInTimezoneToUtcIso(y, mo, d, Math.floor(startMin / 60), startMin % 60, 0, salonTimezone)
      const endIso = endMin >= 1440
        ? wallTimeInTimezoneToUtcIso(y, mo, d + 1, 0, 0, 0, salonTimezone)
        : wallTimeInTimezoneToUtcIso(y, mo, d, Math.floor(endMin / 60), endMin % 60, 0, salonTimezone)
      setPendingInterval({ start: new Date(startIso), end: new Date(endIso) })
    } catch (e) {
      toast.error(formatUserError(e, 'Не удалось собрать интервал'))
    }
  }

  function captureScroll() {
    const scroller = wrapRef.current?.querySelector('.fc-scroller-liquid-absolute, .fc-scroller') as HTMLElement | null
    if (scroller) scrollPreserve.current = scroller.scrollTop
  }

  function restoreScroll() {
    const top = scrollPreserve.current
    if (top == null) return
    requestAnimationFrame(() => {
      const scroller = wrapRef.current?.querySelector('.fc-scroller-liquid-absolute, .fc-scroller') as HTMLElement | null
      if (scroller) scroller.scrollTop = top
    })
  }

  useEffect(() => {
    const api = calendarRef.current?.getApi()
    const update = () => api?.updateSize()
    update()
    const id = window.setTimeout(update, 50)
    window.addEventListener('resize', update)
    return () => {
      window.clearTimeout(id)
      window.removeEventListener('resize', update)
    }
  }, [compact, currentView, embedded])

  useEffect(() => {
    const root = wrapRef.current
    if (!root || embedded || readOnlyOverlay) return
    let timer: number | null = null
    let origin: { x: number; y: number } | null = null
    let detachMove: (() => void) | null = null
    const clear = () => {
      if (timer != null) window.clearTimeout(timer)
      timer = null
      origin = null
      detachMove?.()
      detachMove = null
    }
    const arm = (event: PointerEvent, onFire: () => void) => {
      clear()
      origin = { x: event.clientX, y: event.clientY }
      const onMove = (move: PointerEvent) => {
        if (!origin || timer == null || move.pointerId !== event.pointerId) return
        if (longPressMoved(move.clientX - origin.x, move.clientY - origin.y)) clear()
      }
      const onUp = (up: PointerEvent) => {
        if (up.pointerId !== event.pointerId) return
        clear()
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
      detachMove = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
      }
      timer = window.setTimeout(() => {
        timer = null
        onFire()
        navigator.vibrate?.(10)
      }, LONG_PRESS_MS)
    }
    const onDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (!target || target.closest('.fc-button, a, button')) return
      const eventEl = target.closest('.fc-event') as HTMLElement | null
      if (eventEl) {
        if (eventEl.classList.contains('fc-bg-event') || eventEl.classList.contains('fc-non-business')) return
        const id = eventEl.dataset.calId
        if (!id || id.startsWith('wm:')) return
        arm(event, () => {
          suppressEventClick.current = true
          openEventById(id)
          setSheet('event')
        })
        return
      }
      const slot = target.closest('.fc-timegrid-slot') as HTMLElement | null
      const time = slot?.getAttribute('data-time')
      if (!time) return
      arm(event, () => {
        suppressSelect.current = true
        const [hh, mm] = time.split(':').map(Number)
        const start = new Date(selectedDate)
        start.setHours(hh || 0, mm || 0, 0, 0)
        setSheetSlot(start)
        setBlockStart(isoToDatetimeLocal(start.toISOString(), salonTimezone))
        setBlockEnd(isoToDatetimeLocal(new Date(start.getTime() + 60 * 60 * 1000).toISOString(), salonTimezone))
        setSheet('empty')
      })
    }
    const onContextMenu = (event: MouseEvent) => {
      if (compact) return
      const target = event.target as HTMLElement | null
      const eventEl = target?.closest('.fc-event') as HTMLElement | null
      if (!eventEl || eventEl.classList.contains('fc-bg-event')) return
      const id = eventEl.dataset.calId
      if (!id || id.startsWith('wm:')) return
      event.preventDefault()
      openEventById(id)
      setSheet('event')
    }
    root.addEventListener('pointerdown', onDown)
    root.addEventListener('contextmenu', onContextMenu)
    return () => {
      clear()
      root.removeEventListener('pointerdown', onDown)
      root.removeEventListener('contextmenu', onContextMenu)
    }
    // openEventById is stable enough via events closure; re-bind when grid date/tz changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, readOnlyOverlay, compact, selectedDate, salonTimezone, events])

  async function persistMove(id: string, start: Date | null, end: Date | null, resized: boolean) {
    if (!start || !end) return false
    setMoving(true)
    captureScroll()
    try {
      const startsAt = start.toISOString()
      const endsAt = end.toISOString()
      if (id.startsWith('block:')) {
        await apiRequest(`/v1/planner/blocks/${id.slice(6)}`, {
          method: 'PATCH',
          token: accessToken,
          body: { starts_at: startsAt, ends_at: endsAt },
        })
        await qc.invalidateQueries({ queryKey: ['planner-blocks'] })
        toast.success(resized ? 'Длительность обновлена' : 'Событие перенесено')
      } else if (id.startsWith('appt:')) {
        const body: { starts_at: string; duration_minutes?: number } = { starts_at: startsAt }
        if (resized) body.duration_minutes = Math.round((end.getTime() - start.getTime()) / 60_000)
        await apiRequest(`/v1/appointments/${id.slice(5)}/reschedule`, {
          method: 'POST',
          token: accessToken,
          body,
        })
        await qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
        await qc.invalidateQueries({ queryKey: ['appointments'] })
        toast.success(resized ? 'Длительность обновлена' : 'Запись перенесена')
      }
      setError(null)
      restoreScroll()
      return true
    } catch (e) {
      setError(e)
      toast.error(formatUserError(e, 'Не удалось перенести событие'))
      return false
    } finally {
      setMoving(false)
    }
  }

  async function onDrop(info: EventDropArg) {
    if (readOnlyOverlay || info.event.extendedProps.readonly) {
      info.revert()
      return
    }
    if (info.event.id.startsWith('appt:')) {
      if (!canDragAppointment(String(info.event.extendedProps.status ?? ''), String(info.event.extendedProps.bookingMode ?? ''))) {
        info.revert()
        toast.error('Эту запись нельзя перенести перетаскиванием')
        return
      }
      if (!info.event.start || !info.event.end) {
        info.revert()
        return
      }
      setPendingApptDrop({
        id: info.event.id,
        start: info.event.start,
        end: info.event.end,
        timezone: String(info.event.extendedProps.timezone || salonTimezone),
        revert: () => info.revert(),
      })
      return
    }
    if (!await persistMove(info.event.id, info.event.start, info.event.end, false)) info.revert()
  }

  async function onResize(info: EventResizeDoneArg) {
    if (readOnlyOverlay || info.event.extendedProps.readonly) {
      info.revert()
      return
    }
    if (info.event.id.startsWith('appt:')) {
      if (!canDragAppointment(String(info.event.extendedProps.status ?? ''), String(info.event.extendedProps.bookingMode ?? ''))) {
        info.revert()
        toast.error('Эту запись нельзя изменить')
        return
      }
      if (!await persistMove(info.event.id, info.event.start, info.event.end, true)) info.revert()
      return
    }
    if (!await persistMove(info.event.id, info.event.start, info.event.end, true)) info.revert()
  }

  function openEventById(id: string) {
    const ev = events.find((e) => e.id === id)
    if (!ev) return
    const p = ev.extendedProps ?? {}
    if (p.kind === 'work-mode') return
    const start = ev.start ? new Date(String(ev.start)) : null
    const end = ev.end ? new Date(String(ev.end)) : null
    const sel: CalendarSelection = {
      id,
      kind: p.kind === 'appointment' ? 'appointment' : 'block',
      title: String(ev.title ?? ''),
      category: String(p.categoryLabel ?? ''),
      categoryId: p.category,
      status: p.statusLabel,
      statusRaw: p.status,
      start,
      end,
      location: p.location,
      master: p.master,
      clientName: p.clientName,
      color: p.color,
      serviceId: p.serviceId,
      organizationId: p.organizationId,
      masterUserId: p.masterUserId,
      visitGroupId: p.visitGroupId,
      visitLabel: p.visitLabel,
      durationMinutes: p.durationMinutes,
      priceMinor: p.priceMinor,
      currency: p.currency,
      bookingMode: p.bookingMode,
      timezone: p.timezone,
      readonly: Boolean(p.readonly),
      ownerUserId: p.ownerUserId,
    }
    setSelected(sel)
    if (sel.kind === 'block') {
      setBlockTitle(sel.title)
      setBlockCat(sel.categoryId || (isRepPlanner ? 'personal' : CALENDAR_SERVICE_OTHER))
      setBlockColor(normalizeCalendarColor(sel.color || category(sel.categoryId || 'personal').color, sel.categoryId || 'personal'))
      setBlockStart(sel.start ? isoToDatetimeLocal(sel.start.toISOString(), salonTimezone) : '')
      setBlockEnd(sel.end ? isoToDatetimeLocal(sel.end.toISOString(), salonTimezone) : '')
    }
  }

  function onEventClick(info: EventClickArg) {
    if (info.event.display === 'background') return
    if (suppressEventClick.current) {
      suppressEventClick.current = false
      return
    }
    setSheet(null)
    openEventById(info.event.id)
  }

  function openSchedulePanel(tab: ScheduleEditorTab = 'hours', slot?: Date | null) {
    if (ownerMode) {
      // ScheduleEditor staff APIs target exactly one master (StaffPage pattern).
      // Derive target from ownerMasterIds when the panel is open — no separate state (avoids RR race).
      if (ownerMasterIds == null || ownerMasterIds.length !== 1) {
        toast.error('Выберите одного мастера в фильтре, чтобы открыть его график')
        return
      }
    }
    const next = new URLSearchParams(searchParams)
    next.set('panel', 'schedule')
    next.set('tab', tab)
    if (slot) {
      next.set('start', slot.toISOString())
      next.set('end', new Date(slot.getTime() + 60 * 60 * 1000).toISOString())
    } else {
      next.delete('start')
      next.delete('end')
    }
    setSearchParams(next, { replace: true })
  }

  function closeSchedulePanel() {
    const next = new URLSearchParams(searchParams)
    next.delete('panel')
    next.delete('tab')
    next.delete('start')
    next.delete('end')
    setSearchParams(next, { replace: true })
  }

  /** Owner staff target while schedule drawer is open; masterMode → self (undefined). */
  const scheduleTargetMasterId =
    ownerMode && schedulePanelOpen && ownerMasterIds != null && ownerMasterIds.length === 1
      ? ownerMasterIds[0]
      : ''

  function markDayOffFor(day: Date) {
    const ymd = zonedYmd(day, salonTimezone)
    const [y, mo, d] = ymd.split('-').map(Number)
    try {
      const startIso = wallTimeInTimezoneToUtcIso(y, mo, d, 0, 0, 0, salonTimezone)
      const endIso = wallTimeInTimezoneToUtcIso(y, mo, d, 23, 59, 0, salonTimezone)
      saveWorkInterval.mutate({ start: new Date(startIso), end: new Date(endIso), isDayOff: true })
    } catch (e) {
      toast.error(formatUserError(e, 'Не удалось отметить выходной'))
    }
  }

  function onDatesSet(info: DatesSetArg) {
    const viewType = normalizeCalendarViewId(info.view.type, defaultView)
    if (isCalendarViewId(viewType) && viewType !== currentView) {
      setCurrentView(viewType)
      setSavedView(viewType)
    }
    selectedDateRef.current = info.view.currentStart
    setSelectedDate(info.view.currentStart)
    const next = { from: info.start.toISOString(), to: info.end.toISOString() }
    setRange((current) => current.from === next.from && current.to === next.to ? current : next)
    restoreScroll()
  }

  function onSelectSlot(info: DateSelectArg) {
    if (suppressSelect.current) {
      suppressSelect.current = false
      info.view.calendar.unselect()
      return
    }
    if (readOnlyOverlay) {
      info.view.calendar.unselect()
      return
    }
    const start = info.start
    const end = info.end ?? new Date(info.start.getTime() + 60 * 60 * 1000)
    if (intervalMode) {
      setPendingInterval({ start, end })
      info.view.calendar.unselect()
      return
    }
    if (compact) {
      // Phone opens the action sheet from a still long-press. A moved touch is a scroll.
      info.view.calendar.unselect()
      return
    }
    setBlockStart(isoToDatetimeLocal(start.toISOString(), salonTimezone))
    setBlockEnd(isoToDatetimeLocal(end.toISOString(), salonTimezone))
    setBlockColor(normalizeCalendarColor(category(blockCat).color, blockCat))
    setEditorOpen(true)
    info.view.calendar.unselect()
  }

  function changeView(id: CalendarViewId) {
    setCurrentView(id)
    setSavedView(id)
    const ownerBoardView = ownerMode && (id === 'timeGridDay' || id === 'timeGridWeek')
    if ((compact && (id === 'timeGridDay' || id === 'dayGridMonth')) || ownerBoardView) {
      // Day/month list or owner boards unmount FullCalendar — keep a wide fetch window.
      ensureRangeCovers(selectedDate)
    }
    if (!(compact && (id === 'dayGridMonth' || id === 'timeGridDay')) && !ownerBoardView) {
      calendarRef.current?.getApi().changeView(id)
    }
  }

  function ensureRangeCovers(date: Date) {
    const start = new Date(date)
    start.setDate(start.getDate() - 7)
    start.setHours(0, 0, 0, 0)
    const end = new Date(date)
    end.setDate(end.getDate() + 21)
    end.setHours(23, 59, 59, 999)
    const needFrom = start.getTime()
    const needTo = end.getTime()
    setRange((current) => {
      const curFrom = new Date(current.from).getTime()
      const curTo = new Date(current.to).getTime()
      if (needFrom >= curFrom && needTo <= curTo) return current
      return {
        from: new Date(Math.min(curFrom, needFrom)).toISOString(),
        to: new Date(Math.max(curTo, needTo)).toISOString(),
      }
    })
  }

  function goToDate(date: Date) {
    selectedDateRef.current = date
    setSelectedDate(date)
    ensureRangeCovers(date)
    calendarRef.current?.getApi().gotoDate(date)
  }

  function flashSwipe() {
    if (prefersReducedMotion()) return
    setSwipeFlash(true)
    window.setTimeout(() => setSwipeFlash(false), 180)
  }

  function shiftPeriod(delta: number) {
    const api = calendarRef.current?.getApi()
    if (api) {
      if (delta > 0) api.next()
      else api.prev()
      selectedDateRef.current = api.getDate()
      setSelectedDate(api.getDate())
    } else {
      const next = new Date(selectedDateRef.current)
      if (currentView === 'dayGridMonth') next.setMonth(next.getMonth() + delta)
      else if (currentView === 'timeGridWeek' || currentView === 'listWeek') next.setDate(next.getDate() + delta * 7)
      else next.setDate(next.getDate() + delta)
      goToDate(next)
    }
    flashSwipe()
  }

  function shiftDay(delta: number) {
    // Prefer FC's current date when mounted; ref avoids lost clicks under rapid taps.
    const base = calendarRef.current?.getApi()?.getDate() ?? selectedDateRef.current
    const next = new Date(base)
    next.setDate(next.getDate() + delta)
    goToDate(next)
    flashSwipe()
  }

  function openCreateAt(date: Date, masterUserId?: string) {
    if (readOnlyOverlay) return
    setCreateOwnerUserId(masterUserId?.trim() || '')
    const ymd = zonedYmd(date, salonTimezone)
    const [year, month, day] = ymd.split('-').map(Number)
    const hoursToday = (hours.data?.items ?? []).find((h) => h.weekday === weekdayIndex(date, salonTimezone))
    const workStart = hoursToday ? hoursToday.start_minute : 10 * 60
    const workEnd = hoursToday ? hoursToday.end_minute : 19 * 60
    const clockMin = date.getHours() * 60 + date.getMinutes()
    const startMin = clockMin >= workStart && clockMin <= workEnd - 30 ? clockMin : workStart
    const startH = Math.floor(startMin / 60)
    const startM = startMin % 60
    try {
      const startIso = wallTimeInTimezoneToUtcIso(year, month, day, startH, startM, 0, salonTimezone)
      const endIso = new Date(new Date(startIso).getTime() + 60 * 60 * 1000).toISOString()
      setBlockStart(isoToDatetimeLocal(startIso, salonTimezone))
      setBlockEnd(isoToDatetimeLocal(endIso, salonTimezone))
    } catch {
      setBlockStart(`${ymd}T10:00`)
      setBlockEnd(`${ymd}T11:00`)
    }
    setBlockColor(normalizeCalendarColor(category(blockCat).color, blockCat))
    setEditorOpen(true)
  }

  function openMobileSlot(date: Date, masterUserId?: string) {
    if (readOnlyOverlay) return
    const isAssignedMaster = hasMasterAccess(user) && (!masterUserId || masterUserId === user?.id)
    if (compact && isAssignedMaster) {
      const wallTime = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
      if (Date.parse(datetimeLocalToIso(wallTime, salonTimezone)) > Date.now()) {
        setBookingSlot(date)
        return
      }
    }
    openCreateAt(date, masterUserId)
  }

  function openMasterDay(masterUserId: string) {
    if (!compact) {
      navigate(`/masters/${masterUserId}`)
      return
    }
    setOwnerMasterIds([masterUserId])
    changeView('timeGridDay')
  }

  function submitCreate() {
    if (!blockStart || !blockEnd) return
    if (blockEnd <= blockStart) {
      setError('Конец события должен быть позже начала')
      return
    }
    const banned = moderationError(blockTitle)
    if (banned) {
      setError(banned)
      return
    }
    setError(null)
    createBlock.mutate()
  }

  function saveDisplayRange() {
    const result = validateDisplayRange(rangeDraft.from, rangeDraft.to)
    if (!result.ok) {
      setRangeError(result.error)
      return
    }
    setRangeError(null)
    setDisplayRangePref(result.value)
    toast.success('Рабочий день календаря сохранён')
  }

  function onPointerDownSwipe(e: ReactPointerEvent) {
    if (navMode !== 'swipe') return
    if (e.pointerType === 'mouse') return
    const target = e.target as HTMLElement | null
    if (
      target?.closest('.fc-event') ||
      target?.closest('.fc-event-resizer') ||
      target?.closest('.cal-resize-handle') ||
      target?.closest('.cal-slot-event-shell') ||
      target?.closest('.cal-masters-event-shell') ||
      target?.closest('button') ||
      target?.closest('a') ||
      target?.closest('input') ||
      target?.closest('select') ||
      target?.closest('textarea')
    ) {
      swipeStart.current = null
      return
    }
    if (interacting.current) {
      swipeStart.current = null
      return
    }
    swipeStart.current = { x: e.clientX, y: e.clientY, id: e.pointerId, t: Date.now(), blocked: false }
  }

  function onPointerMoveSwipe(e: ReactPointerEvent) {
    const start = swipeStart.current
    if (!start || start.id !== e.pointerId || start.blocked) return
    const dy = Math.abs(e.clientY - start.y)
    const dx = Math.abs(e.clientX - start.x)
    // Vertical scroll / drag intent cancels swipe navigation.
    if (dy > 16 && dy > dx) {
      swipeStart.current = { ...start, blocked: true }
    }
  }

  function onPointerUpSwipe(e: ReactPointerEvent) {
    const start = swipeStart.current
    swipeStart.current = null
    if (navMode !== 'swipe') return
    if (!start || start.id !== e.pointerId || start.blocked) return
    if (Date.now() - start.t > 600) return
    const dir = detectHorizontalSwipe(e.clientX - start.x, e.clientY - start.y)
    if (!dir) return
    if (swipeStep(currentView, compact) === 'day') {
      shiftDay(dir === 'left' ? 1 : -1)
    } else {
      shiftPeriod(dir === 'left' ? 1 : -1)
    }
  }

  async function applyMoveCopyTargets(targets: Array<{ day: string; startMin: number }>) {
    const ctx = moveCopy
    if (!ctx || !ctx.selection.start || !ctx.selection.end) return
    const blockId = ctx.selection.id.startsWith('block:') ? ctx.selection.id.slice(6) : ''
    if (!blockId) return
    const durationMin = Math.max(15, Math.round((ctx.selection.end.getTime() - ctx.selection.start.getTime()) / 60_000))
    setMoveCopyBusy(true)
    try {
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i]
        const [y, mo, d] = t.day.split('-').map(Number)
        const startsAt = wallTimeInTimezoneToUtcIso(y, mo, d, Math.floor(t.startMin / 60), t.startMin % 60, 0, salonTimezone)
        const endsAt = new Date(new Date(startsAt).getTime() + durationMin * 60_000).toISOString()
        const payload = {
          title: ctx.selection.title,
          category: ctx.selection.categoryId || blockCat,
          color: normalizeCalendarColor(ctx.selection.color || category(ctx.selection.categoryId || blockCat).color, ctx.selection.categoryId || blockCat),
          starts_at: startsAt,
          ends_at: endsAt,
          timezone: salonTimezone,
          organization_id: orgID,
          owner_user_id: ctx.selection.ownerUserId || undefined,
        }
        if (ctx.mode === 'move' && i === 0) {
          await apiRequest(`/v1/planner/blocks/${blockId}`, { method: 'PATCH', token: accessToken, body: payload })
        } else {
          await apiRequest('/v1/planner/blocks', { token: accessToken, body: payload })
        }
      }
      await qc.invalidateQueries({ queryKey: ['planner-blocks'] })
      toast.success(ctx.mode === 'move' ? 'Событие перенесено' : 'Событие скопировано')
      setMoveCopy(null)
      setSheet(null)
      setSelected(null)
      setError(null)
    } catch (e) {
      setError(e)
      toast.error(formatUserError(e, ctx.mode === 'move' ? 'Не удалось перенести событие' : 'Не удалось скопировать событие'))
    } finally {
      setMoveCopyBusy(false)
    }
  }

  async function applyAppointmentMove(target: { day: string; startMin: number }) {
    const appt = moveCopy?.selection
    if (!appt || appt.kind !== 'appointment' || !appt.start || !appt.end || !appt.id.startsWith('appt:')) return
    const durationMin = Math.max(15, appt.durationMinutes ?? Math.round((appt.end.getTime() - appt.start.getTime()) / 60_000))
    const [y, mo, d] = target.day.split('-').map(Number)
    const startsAt = wallTimeInTimezoneToUtcIso(y, mo, d, Math.floor(target.startMin / 60), target.startMin % 60, 0, salonTimezone)
    setMoveCopyBusy(true)
    try {
      await apiRequest(`/v1/appointments/${appt.id.slice(5)}/reschedule`, {
        method: 'POST',
        token: accessToken,
        body: { starts_at: startsAt, duration_minutes: durationMin },
      })
      await qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
      await qc.invalidateQueries({ queryKey: ['appointments'] })
      toast.success('Запись перенесена')
      setMoveCopy(null)
      setSheet(null)
      setSelected(null)
    } catch (e) {
      setError(e)
      toast.error(formatUserError(e, 'Не удалось перенести запись'))
    } finally {
      setMoveCopyBusy(false)
    }
  }

  async function applyAppointmentCopy(targets: Array<{ day: string; startMin: number }>) {
    const appt = moveCopy?.selection
    if (!appt || appt.kind !== 'appointment' || !appt.id.startsWith('appt:') || targets.length === 0) return
    setMoveCopyBusy(true)
    try {
      const bodyTargets = targets.map((t) => {
        const [y, mo, d] = t.day.split('-').map(Number)
        return {
          starts_at: wallTimeInTimezoneToUtcIso(y, mo, d, Math.floor(t.startMin / 60), t.startMin % 60, 0, salonTimezone),
        }
      })
      const res = await apiRequest<{
        items: Appointment[]
        errors?: Array<{ starts_at: string; error?: { code?: string; message?: string } }>
      }>(`/v1/appointments/${appt.id.slice(5)}/copy`, {
        method: 'POST',
        token: accessToken,
        body: { targets: bodyTargets },
      })
      await qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
      await qc.invalidateQueries({ queryKey: ['appointments'] })
      const ok = res.items?.length ?? 0
      const fail = res.errors?.length ?? 0
      if (ok && !fail) toast.success(ok === 1 ? 'Запись скопирована' : `Скопировано записей: ${ok}`)
      else if (ok && fail) toast.success(`Скопировано: ${ok}, не удалось: ${fail}`)
      else toast.error('Не удалось скопировать запись')
      setMoveCopy(null)
      setSheet(null)
      setSelected(null)
      setError(null)
    } catch (e) {
      setError(e)
      toast.error(formatUserError(e, 'Не удалось скопировать запись'))
    } finally {
      setMoveCopyBusy(false)
    }
  }

  async function applyGridResize(id: string, startMin: number, endMin: number) {
    if (readOnlyOverlay || endMin - startMin < 15) return
    const ymd = zonedYmd(selectedDate, salonTimezone)
    const [y, mo, d] = ymd.split('-').map(Number)
    const startsAt = wallTimeInTimezoneToUtcIso(y, mo, d, Math.floor(startMin / 60), startMin % 60, 0, salonTimezone)
    const endsAt = wallTimeInTimezoneToUtcIso(y, mo, d, Math.floor(endMin / 60), endMin % 60, 0, salonTimezone)
    await persistMove(id, new Date(startsAt), new Date(endsAt), true)
  }

  useEffect(() => {
    if (pendingInterval) setPendingDayOff(false)
  }, [pendingInterval])

  const ownerBranchProfilesPending = ownerMode && Boolean(branchFilter) && masters.isLoading && masterIDs.length > 0
  const loading = appointments.isLoading || blocks.isLoading || hours.isLoading || ownerBranchProfilesPending
  const ownerNeedsBranch = ownerMode && salonBranches.length > 1 && !branchFilter
  // Owner day/week: multi-master boards (also correct for a single master column).
  const showMastersDay = ownerMode && !embedded && !ownerNeedsBranch && currentView === 'timeGridDay'
  const showMastersWeek = ownerMode && !embedded && !ownerNeedsBranch && currentView === 'timeGridWeek'
  const showOwnerBoard = showMastersDay || showMastersWeek
  // Phone day + month: reference list / month grid. List/week keep FullCalendar unless owner board.
  const showMobileDayList = compact && (currentView === 'timeGridDay' || currentView === 'dayGridMonth') && !showOwnerBoard
  const showMobileFc = compact && !showMobileDayList && !showOwnerBoard
  const apptId = selected?.kind === 'appointment' && selected.id.startsWith('appt:') ? selected.id.slice(5) : ''

  useEffect(() => {
    if (showMobileDayList || showOwnerBoard) return
    const api = calendarRef.current?.getApi()
    if (!api) return
    api.setOption('slotMinTime', slotMinTime)
    api.setOption('slotMaxTime', slotMaxTime)
  }, [showMobileDayList, showOwnerBoard, slotMinTime, slotMaxTime])

  useEffect(() => {
    if (showMobileDayList || showOwnerBoard) return
    const id = requestAnimationFrame(() => calendarRef.current?.getApi().updateSize())
    return () => cancelAnimationFrame(id)
  }, [showMobileDayList, showOwnerBoard, currentView, loading])

  useEffect(() => {
    const topbar = document.querySelector('.topbar') as HTMLElement | null
    const apply = () => {
      const h = topbar ? Math.ceil(topbar.getBoundingClientRect().height) : 0
      document.documentElement.style.setProperty('--cal-app-top', `${h}px`)
    }
    apply()
    const ro = topbar && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null
    if (topbar) ro?.observe(topbar)
    return () => {
      ro?.disconnect()
      document.documentElement.style.removeProperty('--cal-app-top')
    }
  }, [])

  useEffect(() => {
    if (scrolledOnce.current || loading || showMobileDayList || showOwnerBoard) return
    scrolledOnce.current = true
    requestAnimationFrame(() => {
      const wrap = wrapRef.current
      if (!wrap) return
      const now = new Date()
      const hh = String(Math.max(0, Math.floor((minutesFromMidnight(now, salonTimezone) - 30) / 60))).padStart(2, '0')
      const mm = String(Math.floor(((minutesFromMidnight(now, salonTimezone) - 30) % 60 + 60) % 60 / 15) * 15).padStart(2, '0')
      const slot =
        wrap.querySelector(`.fc-timegrid-slot-lane[data-time^="${hh}:${mm}"]`) ||
        wrap.querySelector('.fc-timegrid-now-indicator-line') ||
        wrap.querySelector('.fc-event')
      slot?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    })
  }, [loading, showMobileDayList, showOwnerBoard, salonTimezone])

  const titleSuggestions = useMemo(() => {
    const fromCats = palette.map((c) => c.label)
    const fromHistory = (blocks.data?.items ?? []).map((b) => String(b.title || '').trim()).filter(Boolean)
    const defaults = ['Личное время', 'Перерыв', 'Задача', 'Доставка', 'Встреча']
    const seen = new Set<string>()
    const out: string[] = []
    for (const t of [...defaults, ...fromCats, ...fromHistory]) {
      const key = t.toLocaleLowerCase('ru')
      if (!t || seen.has(key)) continue
      seen.add(key)
      out.push(t)
    }
    return out
  }, [palette, blocks.data?.items])

  const colorTokenPicker = (value: string, onPick: (token: string) => void) => (
    <div className="calendar-color-token-grid" role="listbox" aria-label="Цвет">
      {CALENDAR_COLOR_TOKENS.map((token) => (
        <button
          key={token}
          type="button"
          role="option"
          aria-selected={value === token}
          aria-label={CALENDAR_COLOR_LABELS[token]}
          className={`calendar-color-swatch cal-color-${token} ${value === token ? 'is-selected' : ''}`}
          onClick={() => onPick(token)}
        />
      ))}
    </div>
  )

  const editorForm = (
    <>
      <TitleSuggestInput
        id="cal-block-title"
        label="Название"
        value={blockTitle}
        onChange={setBlockTitle}
        suggestions={titleSuggestions}
        autoFocus
        required
      />
      <div className="field">
        <label htmlFor="cal-block-cat">{isRepPlanner ? 'Категория' : 'Услуга / тип'}</label>
        <select id="cal-block-cat" value={blockCat} onChange={(e) => { setBlockCat(e.target.value); setBlockColor(normalizeCalendarColor(category(e.target.value).color, e.target.value)) }}>
          {(isRepPlanner ? palette.filter((c) => !c.system) : serviceOptions).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <p className="muted">{isRepPlanner ? 'Тип занятости в планере (перерыв, задача, блокировка и т.д.).' : 'Связь с услугой каталога или «Прочее» для личных блоков.'}</p>
      </div>
      <div className="field"><span className="label">Цвет</span>{colorTokenPicker(blockColor, setBlockColor)}</div>
      <div className="field"><label htmlFor="cal-block-start">Начало</label><input id="cal-block-start" type="datetime-local" value={blockStart} onChange={(e) => setBlockStart(e.target.value)} aria-required="true" /></div>
      <div className="field"><label htmlFor="cal-block-end">Конец</label><input id="cal-block-end" type="datetime-local" value={blockEnd} onChange={(e) => setBlockEnd(e.target.value)} aria-required="true" /></div>
      <button className="btn btn-primary" type="button" disabled={createBlock.isPending || !blockStart || !blockEnd} onClick={submitCreate}>
        {createBlock.isPending ? 'Сохраняем…' : 'Добавить в календарь'}
      </button>
      <ErrorBanner error={error} fallbackTitle="Не удалось создать событие" />
    </>
  )

  const detailBody = selected?.kind === 'appointment' ? (
    <div className="calendar-detail stack" data-testid="calendar-detail">
      {selected.status ? <span className={`badge ${statusBadgeClass(selected.statusRaw || '')}`}>{selected.status}</span> : null}
      <div className="calendar-detail-time">
        {selected.start && selected.end
          ? formatRangeInTimezone(selected.start.toISOString(), selected.end.toISOString(), selected.timezone || salonTimezone)
          : null}
      </div>
      <dl className="calendar-detail-list">
        {selected.clientName ? <><dt>Клиент</dt><dd>{selected.clientName}</dd></> : null}
        {selected.title ? <><dt>Услуга</dt><dd>{selected.title}</dd></> : null}
        {selected.master ? <><dt>Мастер</dt><dd>{selected.master}</dd></> : null}
        {selected.location ? <><dt>Место</dt><dd>{selected.location}</dd></> : null}
        {selected.durationMinutes ? <><dt>Длительность</dt><dd>{selected.durationMinutes} мин</dd></> : null}
        {typeof selected.priceMinor === 'number' ? <><dt>Цена</dt><dd>{formatMoney(selected.priceMinor, selected.currency)}</dd></> : null}
      </dl>
      {selected.visitLabel ? <p className="cal-visit-link">Один визит: {selected.visitLabel}</p> : null}
      {selected.readonly ? <p className="muted">Запись только для просмотра — перенос недоступен.</p> : null}
      <ErrorBanner error={error} fallbackTitle="Не удалось изменить запись" />
      {user?.id === selected.masterUserId && selected.serviceId && selected.organizationId && (
        <CalendarAvailability
          token={accessToken}
          organizationId={selected.organizationId}
          serviceId={selected.serviceId}
          appointmentId={apptId}
        />
      )}
      <div className="row gap wrap">
        {!selected.readonly && canDragAppointment(selected.statusRaw, selected.bookingMode) ? (
          <>
            <button className="btn btn-secondary" type="button" onClick={() => setRescheduleOpen(true)}>Перенести</button>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                if (!selected.start || !selected.end) return
                setMoveCopy({ mode: 'copy', selection: selected })
              }}
            >
              Копировать
            </button>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                if (!selected.start || !selected.end) return
                setMoveCopy({ mode: 'copy', multiDay: true, selection: selected })
              }}
            >
              На несколько дней
            </button>
          </>
        ) : null}
        {!selected.readonly && selected.statusRaw === 'completed' && selected.bookingMode !== 'fixed_window' ? (
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => {
              if (!selected.start || !selected.end) return
              setMoveCopy({ mode: 'copy', multiDay: true, selection: selected })
            }}
          >
            Копировать на дни
          </button>
        ) : null}
        <button className="btn btn-primary" type="button" onClick={() => navigate(`/appointments/${apptId}`)}>Открыть запись</button>
      </div>
    </div>
  ) : selected ? (
    <div className="calendar-detail stack" data-testid="calendar-detail">
      {selected.readonly ? (
        <p className="muted">Событие только для просмотра.</p>
      ) : (
        <>
          <TitleSuggestInput
            id="cal-edit-title"
            label="Название"
            value={blockTitle}
            onChange={setBlockTitle}
            suggestions={titleSuggestions}
          />
          <div className="field">
            <label htmlFor="cal-edit-cat">{isRepPlanner ? 'Категория' : 'Услуга / тип'}</label>
            <select id="cal-edit-cat" value={blockCat} onChange={(e) => setBlockCat(e.target.value)}>
              {(isRepPlanner ? palette.filter((c) => !c.system) : serviceOptions).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
            <p className="muted">{isRepPlanner ? 'Тип занятости в планере (перерыв, задача, блокировка и т.д.).' : 'Связь с услугой каталога или «Прочее» для личных блоков.'}</p>
          </div>
          <div className="field"><span className="label">Цвет</span>{colorTokenPicker(blockColor, setBlockColor)}</div>
          <div className="field"><label htmlFor="cal-edit-start">Начало</label><input id="cal-edit-start" type="datetime-local" value={blockStart} onChange={(e) => setBlockStart(e.target.value)} /></div>
          <div className="field"><label htmlFor="cal-edit-end">Конец</label><input id="cal-edit-end" type="datetime-local" value={blockEnd} onChange={(e) => setBlockEnd(e.target.value)} /></div>
          <button className="btn btn-primary" type="button" disabled={saveBlock.isPending || !blockStart || !blockEnd} onClick={() => saveBlock.mutate()}>
            {saveBlock.isPending ? 'Сохраняем…' : 'Сохранить изменения'}
          </button>
          <button className="btn btn-danger" type="button" disabled={removeBlock.isPending} onClick={() => removeBlock.mutate(selected.id.slice(6))}>Удалить событие</button>
        </>
      )}
      <ErrorBanner error={error} fallbackTitle="Не удалось изменить событие" />
    </div>
  ) : null

  const settingsPanel = (
    <div className="stack calendar-color-settings" data-testid="calendar-settings">
      {ownerMode ? (
        <div className="stack gap">
          <strong>Филиал</strong>
          <p className="muted">Фильтр мастеров вынесен в основные controls календаря.</p>
          {(cabinet.kind === 'chain_owner' || salonBranches.length > 1) ? (
            <div className="field">
              <label htmlFor="cal-settings-branch">Филиал</label>
              <select
                id="cal-settings-branch"
                data-testid="calendar-branch-switcher"
                value={branchFilter}
                onChange={(e) => {
                  setBranchFilter(e.target.value)
                  setOwnerMasterIds(null)
                  if (e.target.value) cabinet.setSelectedBranchId(e.target.value)
                }}
              >
                <option value="">Выберите филиал</option>
                {salonBranches.map((b) => <option key={b.id} value={b.id}>{branchLabel(b, salonBranches)}</option>)}
              </select>
              {branchFilter ? (
                <p className="muted" data-testid="calendar-branch-timezone">Часовой пояс сетки: {salonTimezone}</p>
              ) : (
                <p className="muted">Расписание владельца показывается относительно выбранного филиала.</p>
              )}
            </div>
          ) : salonBranches[0] ? (
            <p className="muted" data-testid="calendar-branch-timezone">
              Филиал: {branchLabel(salonBranches[0], salonBranches)} · {salonTimezone}
            </p>
          ) : null}
        </div>
      ) : null}

      <div>
        <strong>Диапазон сетки</strong>
        <p className="muted">Отображаемые часы, например 09:00–21:00. События вне диапазона всё равно видны — сетка чуть расширится.</p>
      </div>
      <div className="field-pair calendar-display-range">
        <div className="field">
          <label htmlFor="cal-range-from">Начало</label>
          <TimeSelect
            id="cal-range-from"
            value={rangeDraft.from}
            onChange={(from) => setRangeDraft((r) => ({ ...r, from }))}
            aria-required
          />
        </div>
        <div className="field">
          <label htmlFor="cal-range-to">Конец</label>
          <TimeSelect
            id="cal-range-to"
            value={rangeDraft.to}
            onChange={(to) => setRangeDraft((r) => ({ ...r, to }))}
            aria-required
          />
        </div>
      </div>
      {rangeError ? <p className="muted" role="alert">{rangeError}</p> : null}
      <button className="btn btn-secondary" type="button" onClick={saveDisplayRange}>Сохранить диапазон сетки</button>
      {rememberedInterval ? (
        <button
          className="btn btn-ghost"
          type="button"
          onClick={() => {
            setDisplayRangePref(rememberedInterval)
            setRangeDraft(rememberedInterval)
            toast.success(`Применён интервал ${rememberedInterval.from}–${rememberedInterval.to}`)
          }}
        >
          Применить сохранённый интервал ({rememberedInterval.from}–{rememberedInterval.to})
        </button>
      ) : null}

      <div>
        <strong>Навигация</strong>
        <p className="muted">Свайп листает день / неделю / месяц. По умолчанию — кнопки, чтобы не мешать прокрутке и перетаскиванию.</p>
      </div>
      <div className="segmented segmented--2" role="radiogroup" aria-label="Навигация календаря" data-testid="calendar-nav-mode">
        <label className={navMode === 'buttons' ? 'is-active' : undefined}>
          <input
            type="radio"
            name="calendar-nav-mode"
            checked={navMode === 'buttons'}
            onChange={() => setNavModePref('buttons')}
          />
          Кнопками
        </label>
        <label className={navMode === 'swipe' ? 'is-active' : undefined}>
          <input
            type="radio"
            name="calendar-nav-mode"
            checked={navMode === 'swipe'}
            onChange={() => setNavModePref('swipe')}
          />
          Свайпом
        </label>
      </div>

      <div className="row wrap gap">
        <button
          className="btn btn-secondary"
          type="button"
          data-testid="settings-open-schedule"
          onClick={() => {
            setSettingsOpen(false)
            openSchedulePanel('hours')
          }}
        >
          Установка графика
        </button>
        <Link className="btn btn-secondary" to="/master" onClick={() => setSettingsOpen(false)}>Профиль мастера</Link>
      </div>
    </div>
  )

  const ownerViewOptions = ownerMode
    ? CALENDAR_VIEW_OPTIONS.filter((o) => o.id !== 'listWeek')
    : CALENDAR_VIEW_OPTIONS

  const body = (
    <div
      className={`stack calendar-shell ${showMobileDayList ? 'is-mobile-day' : ''} ${showMobileFc ? 'is-mobile-fc' : ''} ${showMastersDay ? 'is-masters-day' : ''} ${showMastersWeek ? 'is-masters-week' : ''} ${currentView === 'timeGridWeek' && !showMastersWeek ? 'is-fc-week' : ''} ${embedded ? 'is-embedded' : ''} ${swipeFlash ? 'is-swipe-transition' : ''} ${navMode === 'swipe' ? 'is-nav-swipe' : 'is-nav-buttons'}`}
      style={{ touchAction: 'pan-y' }}
      onPointerDown={onPointerDownSwipe}
      onPointerMove={onPointerMoveSwipe}
      onPointerUp={onPointerUpSwipe}
      onPointerCancel={() => { swipeStart.current = null }}
    >
      <div className="calendar-chrome calendar-toolbar-sticky" ref={toolbarRef}>
        {!embedded && (
          <div className="calendar-page-head">
            {showMobileDayList || compact ? (
              <h1 className="calendar-page-title">
                {ownerMode ? 'Календарь салона' : 'Мой календарь'}
              </h1>
            ) : (
              <div className="stack-sm">
                <p className="eyebrow">Расписание</p>
                <h1>{ownerMode ? 'Календарь салона' : 'Мой календарь'}</h1>
                <p className="muted">
                  Переносите события — при конфликте изменение отменится.
                  <Hint id="cal-dnd" title="Работа с расписанием">Личные события можно переносить и растягивать с начала и с конца. Записи клиента — только через подтверждение переноса. Завершённые и чужие события только для просмотра.</Hint>
                </p>
              </div>
            )}
            <div className={`row calendar-page-head-actions ${showMobileDayList || showOwnerBoard ? 'is-compact-day' : ''}`}>
              {!readOnlyOverlay ? (
                <button
                  className="btn btn-secondary btn-compact"
                  type="button"
                  data-testid="calendar-open-schedule"
                  onClick={() => openSchedulePanel('hours')}
                >
                  {compact ? 'График' : 'Установка графика'}
                </button>
              ) : null}
              {!readOnlyOverlay ? (
                <button className="btn btn-primary btn-compact" type="button" onClick={() => (blockStart && blockEnd ? setEditorOpen(true) : openCreateAt(selectedDate))}>+ Событие</button>
              ) : null}
            </div>
          </div>
        )}

        <div className="calendar-controls">
          {ownerMode && !embedded ? (
            <CalendarOwnerMasterFilter
              masters={branchMasterCols}
              selectedIds={ownerMasterIds}
              onChange={setOwnerMasterIds}
            />
          ) : null}
          <div className="calendar-view-tabs" aria-label="Режим календаря" data-testid="calendar-view-tabs">
            {ownerViewOptions.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                className={`chip ${currentView === id ? 'active' : ''}`}
                aria-pressed={currentView === id}
                onClick={() => changeView(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            className="btn btn-ghost btn-compact calendar-settings-trigger"
            type="button"
            aria-expanded={settingsOpen}
            data-testid="calendar-open-settings"
            onClick={() => setSettingsOpen(true)}
          >
            Настройки
          </button>
        </div>

        {showOwnerBoard ? (
          <div className="cal-owner-schedule-head">
            <h2 className="cal-owner-schedule-title" data-testid="calendar-owner-schedule-title">
              {compact ? selectedDate.toLocaleDateString('ru-RU', { timeZone: salonTimezone, day: 'numeric', month: 'long', weekday: 'short' }) : 'Расписание'}
            </h2>
            <div className="cal-mobile-day-nav cal-chrome-day-nav" role="group" aria-label="Навигация по дате">
              <button
                type="button"
                className="btn btn-ghost btn-compact cal-touch"
                onClick={() => (showMastersWeek ? shiftPeriod(-1) : shiftDay(-1))}
                aria-label="Назад"
              >
                {compact ? '‹' : 'Назад'}
              </button>
              <button type="button" className="btn btn-secondary btn-compact cal-touch" data-testid="calendar-owner-today" onClick={() => goToDate(new Date())}>
                Сегодня
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-compact cal-touch"
                onClick={() => (showMastersWeek ? shiftPeriod(1) : shiftDay(1))}
                aria-label="Вперёд"
              >
                {compact ? '›' : 'Вперёд'}
              </button>
            </div>
          </div>
        ) : null}

        {compact && (showMobileFc) ? (
          <div className="cal-mobile-day-nav cal-chrome-day-nav" role="group" aria-label="Навигация по дате">
            <button
              type="button"
              className="btn btn-ghost btn-compact cal-touch"
              onClick={() => shiftPeriod(-1)}
              aria-label="Назад"
            >
              ‹
            </button>
            <button type="button" className="btn btn-secondary btn-compact cal-touch" onClick={() => goToDate(new Date())}>
              Сегодня
            </button>
            <span className="cal-mobile-day-label" aria-live="polite">
              {selectedDate.toLocaleDateString('ru-RU', { timeZone: salonTimezone, month: 'short', day: 'numeric' })}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-compact cal-touch"
              onClick={() => shiftPeriod(1)}
              aria-label="Вперёд"
            >
              ›
            </button>
          </div>
        ) : null}
      </div>

      {!editorOpen && !selected ? <ErrorBanner error={error} fallbackTitle="Не удалось изменить расписание" /> : null}
      {moving ? <p className="muted" aria-live="polite">Сохраняем перенос…</p> : null}
      {intervalMode ? <p className="state-box">Выберите начало и конец интервала, затем сохраните</p> : null}

      {rangeExtendedHint ? (
        <p className="calendar-outside-hint muted" role="status">{rangeExtendedHint}</p>
      ) : null}

      {showMobileDayList ? (
        <CalendarMobile
          events={events}
          timezone={salonTimezone}
          selectedDate={selectedDate}
          hours={hours.data?.items ?? []}
          exceptions={exceptions.data?.items ?? []}
          displayRange={appliedRange}
          baseRange={effectiveRange}
          rangeExtendedHint={rangeExtendedHint}
          loading={loading}
          moving={moving}
          monthMode={currentView === 'dayGridMonth'}
          heading="Расписание"
          intervalSelecting={intervalMode}
          intervalStartMin={intervalStartMin}
          intervalEndMin={intervalEndMin}
          onSelectDate={(d) => {
            goToDate(d)
            if (currentView === 'dayGridMonth') changeView('timeGridDay')
          }}
          onToday={() => goToDate(new Date())}
          onPrev={() => (currentView === 'dayGridMonth' ? shiftPeriod(-1) : shiftDay(-1))}
          onNext={() => (currentView === 'dayGridMonth' ? shiftPeriod(1) : shiftDay(1))}
          onEventClick={(id) => {
            openEventById(id)
            setSheet(null)
          }}
          onEventLongPress={readOnlyOverlay ? undefined : (id) => {
            openEventById(id)
            setSheet('event')
            navigator.vibrate?.(10)
          }}
          onEventResize={readOnlyOverlay ? undefined : applyGridResize}
          onCreateSlot={readOnlyOverlay ? undefined : openMobileSlot}
          onCreateEvent={readOnlyOverlay ? undefined : openCreateAt}
          onLongPressEmpty={readOnlyOverlay ? undefined : (d) => {
            setSheetSlot(d)
            setSheet('empty')
            navigator.vibrate?.(10)
          }}
          onIntervalSlotTap={onMobileIntervalSlot}
          onSaveInterval={confirmMobileInterval}
          onCancelInterval={resetIntervalSelection}
        />
      ) : null}

      {ownerNeedsBranch ? (
        <EmptyState
          title="Выберите филиал"
          text="Расписание владельца всегда показывается относительно выбранного филиала."
          action={(
            <button className="btn btn-secondary" type="button" data-testid="calendar-pick-branch" onClick={() => setSettingsOpen(true)}>
              Открыть настройки
            </button>
          )}
        />
      ) : null}

      {showMastersDay ? (
        <CalendarMastersDay
          masters={masterCols}
          events={events}
          timezone={salonTimezone}
          selectedDate={selectedDate}
          displayRange={appliedRange}
          loading={loading || appointments.isFetching}
          onEventClick={(id) => {
            openEventById(id)
            setSheet(null)
          }}
          onEventLongPress={readOnlyOverlay ? undefined : (id) => {
            openEventById(id)
            setSheet('event')
            navigator.vibrate?.(10)
          }}
          onEventResize={readOnlyOverlay ? undefined : applyGridResize}
          onCreateSlot={readOnlyOverlay ? undefined : openMobileSlot}
          onMasterClick={openMasterDay}
          compact={compact}
        />
      ) : null}

      {showMastersWeek ? (
        <CalendarMastersWeek
          masters={masterCols}
          events={events}
          timezone={salonTimezone}
          weekStart={weekStartFromDate(selectedDate, salonTimezone)}
          loading={loading || appointments.isFetching}
          onEventClick={(id) => {
            openEventById(id)
            setSheet(null)
          }}
          onMasterClick={openMasterDay}
          compact={compact}
        />
      ) : null}

      {!showMobileDayList && !showOwnerBoard && loading ? (
        <div className="calendar-wrap" aria-busy="true">
          <div className="skeleton skeleton-card" />
          <div className="skeleton skeleton-card" />
        </div>
      ) : null}

      {!showMobileDayList && !showOwnerBoard && !loading && hours.data?.items?.length === 0 && appointments.data?.items?.length === 0 ? (
        <EmptyState
          title="Рабочий график пока не задан"
          text="Календарь покажет рабочие часы после того, как мастер сохранит расписание."
          action={(
            <button className="btn btn-secondary" type="button" onClick={() => openSchedulePanel('hours')}>
              Установка графика
            </button>
          )}
        />
      ) : null}

      {!showMobileDayList && !showOwnerBoard ? (
      <div
        className="calendar-wrap"
        ref={wrapRef}
        style={{ ['--cal-slot-min-height' as string]: compact ? '44px' : '3.25em' } as CSSProperties}
      >
        <FullCalendar
          key={`${salonTimezone}-${orgID ?? 'self'}`}
          ref={calendarRef}
          plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin, luxonPlugin]}
          initialView={currentView}
          // Mobile chrome already owns Назад/Сегодня/Вперёд — keep FC title only.
          headerToolbar={
            compact
              ? { left: '', center: 'title', right: '' }
              : { left: 'prev,next today', center: 'title', right: '' }
          }
          buttonIcons={false}
          locale={ruLocale}
          timeZone={salonTimezone}
          height={embedded ? 'auto' : '100%'}
          editable={!readOnlyOverlay}
          selectable={!readOnlyOverlay}
          selectMirror
          eventDurationEditable={!readOnlyOverlay}
          eventStartEditable={!readOnlyOverlay}
          eventResizableFromStart
          snapDuration="00:15:00"
          slotDuration="00:30:00"
          eventDragMinDistance={16}
          selectMinDistance={16}
          dragScroll={false}
          longPressDelay={500}
          eventLongPressDelay={500}
          selectLongPressDelay={500}
          slotLabelFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
          eventAllow={(_span, movingEvent) => {
            if (!movingEvent) return true
            if (movingEvent.extendedProps.readonly) return false
            if (String(movingEvent.id).startsWith('appt:')) {
              return canDragAppointment(
                String(movingEvent.extendedProps.status ?? ''),
                String(movingEvent.extendedProps.bookingMode ?? ''),
              )
            }
            return true
          }}
          slotMinTime={slotMinTime}
          slotMaxTime={slotMaxTime}
          businessHours={businessHours}
          allDaySlot={false}
          nowIndicator
          stickyHeaderDates
          dayMaxEvents={3}
          slotEventOverlap={false}
          eventMaxStack={4}
          events={events}
          eventContent={eventCard}
          eventDidMount={(arg) => {
            arg.el.dataset.calId = arg.event.id
            const css = String(arg.event.extendedProps.colorCss ?? '')
            if (!css || !arg.el.classList.contains('is-planner-block')) return
            arg.el.style.setProperty('--cal-event-accent', css)
            if (arg.el.classList.contains('cal-color-hex')) {
              arg.el.style.setProperty('--cal-hex', css)
            }
          }}
          eventDragStart={() => {
            interacting.current = true
            fcGestureUnlock.current?.()
            fcGestureUnlock.current = lockCalendarGesture(findCalendarScrollRoots(wrapRef.current))
            document.body.dataset.calGestureLockSource = 'fc-eventDragStart'
          }}
          eventDragStop={() => {
            fcGestureUnlock.current?.()
            fcGestureUnlock.current = null
            interacting.current = false
            delete document.body.dataset.calGestureLockSource
          }}
          eventResizeStart={() => {
            interacting.current = true
            // May already be locked from resizer pointerdown; refresh freeze snapshot.
            fcGestureUnlock.current?.()
            fcGestureUnlock.current = lockCalendarGesture(findCalendarScrollRoots(wrapRef.current))
            document.body.dataset.calGestureLockSource = 'fc-eventResizeStart'
          }}
          eventResizeStop={() => {
            fcGestureUnlock.current?.()
            fcGestureUnlock.current = null
            interacting.current = false
            delete document.body.dataset.calGestureLockSource
          }}
          selectAllow={() => {
            interacting.current = true
            return true
          }}
          unselect={() => { interacting.current = false }}
          eventDrop={onDrop}
          eventResize={onResize}
          eventClick={onEventClick}
          select={onSelectSlot}
          datesSet={onDatesSet}
          eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
          buttonText={{ today: 'Сегодня', prev: 'Назад', next: 'Вперёд' }}
        />
      </div>
      ) : null}

      {compact ? (
        <Drawer open={editorOpen} onClose={() => { setEditorOpen(false); setCreateOwnerUserId('') }} title={<div><p className="eyebrow">Календарь</p><h2>Новое событие</h2></div>}>
          {editorForm}
        </Drawer>
      ) : (
        <Modal open={editorOpen} onClose={() => { setEditorOpen(false); setCreateOwnerUserId('') }} title="Новое событие">
          {editorForm}
        </Modal>
      )}

      {compact ? (
        <Drawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          title="Настройки"
          panelClassName="calendar-settings-drawer"
        >
          {settingsPanel}
        </Drawer>
      ) : (
        <Modal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          title="Настройки"
          size="lg"
          className="calendar-settings-modal"
        >
          {settingsPanel}
        </Modal>
      )}

      <Drawer
        open={sheet === 'event' && Boolean(selected)}
        onClose={() => { setSheet(null) }}
        label="Действия с событием"
        title={
          selected?.kind === 'appointment' ? (
            <div>
              <p className="eyebrow">Запись</p>
              <h2>{selected.title}</h2>
            </div>
          ) : selected ? (
            <div>
              <p className="eyebrow">{selected.category}</p>
              <h2>Событие планера</h2>
            </div>
          ) : undefined
        }
      >
        {selected ? (
          <div className="stack cal-action-sheet">
            {selected.kind === 'appointment' ? (
              <>
                <button type="button" className="btn btn-primary" onClick={() => { setSheet(null); navigate(`/appointments/${apptId}`) }}>Открыть</button>
                {!selected.readonly && canDragAppointment(selected.statusRaw, selected.bookingMode) ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (!selected.start || !selected.end) return
                        setMoveCopy({ mode: 'move', selection: selected })
                        setSheet(null)
                      }}
                    >
                      Перенести
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (!selected.start || !selected.end) return
                        setMoveCopy({ mode: 'copy', selection: selected })
                        setSheet(null)
                      }}
                    >
                      Копировать
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (!selected.start || !selected.end) return
                        setMoveCopy({ mode: 'copy', multiDay: true, selection: selected })
                        setSheet(null)
                      }}
                    >
                      Копировать на несколько дней
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => { setSheet(null); setRescheduleOpen(true) }}>Выбрать свободный слот</button>
                  </>
                ) : null}
                {/* Completed flexible visits can still be re-booked as copies via Create rules */}
                {!selected.readonly && selected.statusRaw === 'completed' && selected.bookingMode !== 'fixed_window' ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (!selected.start || !selected.end) return
                        setMoveCopy({ mode: 'copy', selection: selected })
                        setSheet(null)
                      }}
                    >
                      Копировать
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (!selected.start || !selected.end) return
                        setMoveCopy({ mode: 'copy', multiDay: true, selection: selected })
                        setSheet(null)
                      }}
                    >
                      Копировать на несколько дней
                    </button>
                  </>
                ) : null}
                <button type="button" className="btn btn-secondary" onClick={() => setSheet(null)}>Подробнее</button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-primary" onClick={() => setSheet(null)}>Изменить</button>
                {!selected.readonly ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (!selected.start || !selected.end) return
                        setMoveCopy({ mode: 'move', selection: selected })
                        setSheet(null)
                      }}
                    >
                      Перенести
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (!selected.start || !selected.end) return
                        setMoveCopy({ mode: 'copy', selection: selected })
                        setSheet(null)
                      }}
                    >
                      Копировать
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        if (!selected.start || !selected.end) return
                        setMoveCopy({ mode: 'copy', multiDay: true, selection: selected })
                        setSheet(null)
                      }}
                    >
                      Копировать на несколько дней
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={removeBlock.isPending}
                      onClick={() => { removeBlock.mutate(selected.id.slice(6)); setSheet(null); setSelected(null) }}
                    >
                      Удалить
                    </button>
                  </>
                ) : null}
              </>
            )}
            <button type="button" className="btn btn-ghost" onClick={() => { setSheet(null); setSelected(null) }}>Отмена</button>
          </div>
        ) : null}
      </Drawer>

      {compact ? (
        <Drawer
          open={Boolean(selected) && sheet !== 'empty' && sheet !== 'event'}
          onClose={() => { setSelected(null); setRescheduleOpen(false); setSheet(null) }}
          label="Событие календаря"
          title={
            selected?.kind === 'appointment' ? (
              <div>
                <p className="eyebrow">Запись</p>
                <h2>{selected.title}</h2>
              </div>
            ) : selected ? (
              <div>
                <p className="eyebrow">{selected.category}</p>
                <h2>Событие планера</h2>
              </div>
            ) : undefined
          }
        >
          {detailBody}
        </Drawer>
      ) : (
        <Modal
          open={Boolean(selected) && sheet !== 'event'}
          onClose={() => { setSelected(null); setRescheduleOpen(false); setSheet(null) }}
          title={selected?.kind === 'block' ? 'Событие планера' : (selected?.title ?? 'Запись')}
          label="Событие календаря"
        >
          {detailBody}
        </Modal>
      )}

      <Drawer
        open={sheet === 'empty'}
        onClose={() => setSheet(null)}
        title={<div><p className="eyebrow">Доступность</p><h2>Свободный слот</h2></div>}
        label="Действия доступности"
      >
        <div className="stack cal-action-sheet">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setSheet(null)
              openSchedulePanel('hours', sheetSlot)
            }}
          >
            Установить график
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={saveWorkInterval.isPending || !sheetSlot}
            onClick={() => {
              if (!sheetSlot) return
              setSheet(null)
              markDayOffFor(sheetSlot)
            }}
          >
            Выходной на этот день
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setSheet(null)
              if (sheetSlot) {
                setPendingInterval({
                  start: sheetSlot,
                  end: new Date(sheetSlot.getTime() + 60 * 60 * 1000),
                })
                setPendingDayOff(false)
              } else {
                setIntervalMode(true)
                setIntervalStartMin(null)
                setIntervalEndMin(null)
              }
            }}
          >
            Рабочий интервал
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => { setSheet(null); if (sheetSlot) openCreateAt(sheetSlot) }}
          >
            Создать блок
          </button>
          {hasMasterAccess(user) && !ownerMode && (
            <button type="button" className="btn btn-secondary" onClick={() => { setSheet(null); if (sheetSlot) openMobileSlot(sheetSlot) }}>
              Добавить запись
            </button>
          )}
          <Link className="btn btn-ghost" to="/clients" onClick={() => setSheet(null)}>Записать клиента</Link>
          <button type="button" className="btn btn-ghost" onClick={() => setSheet(null)}>Отмена</button>
        </div>
      </Drawer>

      {bookingSlot && (
        <CalendarBookingDialog token={accessToken} slot={bookingSlot} timezone={salonTimezone}
          clients={clients.data?.items ?? []} onClose={() => setBookingSlot(null)} />
      )}

      <Drawer
        open={schedulePanelOpen}
        onClose={closeSchedulePanel}
        title={<div><p className="eyebrow">Календарь</p><h2>Установка графика</h2></div>}
        label="Установка графика"
        panelClassName="schedule-editor-drawer"
      >
        {ownerMode && !scheduleTargetMasterId ? (
          <p className="muted" data-testid="schedule-editor-need-master">
            Выберите одного мастера в фильтре, чтобы открыть его график.
          </p>
        ) : (
          <ScheduleEditor
            embedded
            tab={scheduleTab}
            initialStart={scheduleStartQ}
            initialEnd={scheduleEndQ}
            targetMasterUserId={ownerMode && scheduleTargetMasterId ? scheduleTargetMasterId : undefined}
            targetOrganizationId={ownerMode && scheduleTargetMasterId && orgID ? orgID : undefined}
            onSaved={() => {
              void qc.invalidateQueries({ queryKey: ['calendar-hours'] })
              void qc.invalidateQueries({ queryKey: ['calendar-exceptions'] })
              void qc.invalidateQueries({ queryKey: ['schedule-working-hours'] })
            }}
          />
        )}
      </Drawer>

      {selected?.kind === 'appointment' && apptId ? (
        <RescheduleDialog
          open={rescheduleOpen}
          onClose={() => setRescheduleOpen(false)}
          token={accessToken}
          canOpenCalendar={false}
          appointment={{
            id: apptId,
            service_name: selected.title,
            starts_at: selected.start?.toISOString() ?? '',
            ends_at: selected.end?.toISOString() ?? '',
            status: selected.statusRaw ?? '',
            booking_mode: selected.bookingMode,
            location_timezone: selected.timezone || salonTimezone,
            location_name: selected.location,
            master_user_id: selected.masterUserId ?? '',
          }}
          onSuccess={async () => {
            await qc.invalidateQueries({ queryKey: ['calendar-appointments'] })
            setSelected(null)
            setRescheduleOpen(false)
          }}
        />
      ) : null}

      {pendingApptDrop ? (
        <Modal
          open
          onClose={() => {
            pendingApptDrop.revert()
            setPendingApptDrop(null)
          }}
          title="Перенести запись?"
        >
          <div className="stack">
            <p>
              Новое время: {formatRangeInTimezone(
                pendingApptDrop.start.toISOString(),
                pendingApptDrop.end.toISOString(),
                pendingApptDrop.timezone || salonTimezone,
              )}. Подтвердите, если слот свободен.
            </p>
            <div className="row gap">
              <button
                type="button"
                className="btn btn-primary"
                onClick={async () => {
                  const okMove = await persistMove(pendingApptDrop.id, pendingApptDrop.start, pendingApptDrop.end, false)
                  if (!okMove) pendingApptDrop.revert()
                  setPendingApptDrop(null)
                }}
              >
                Подтвердить
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => { pendingApptDrop.revert(); setPendingApptDrop(null) }}>Отмена</button>
            </div>
          </div>
        </Modal>
      ) : null}

      {moveCopy && moveCopy.selection.start && moveCopy.selection.end ? (
        <CalendarMoveCopyDialog
          open
          mode={moveCopy.mode}
          multiDay={Boolean(moveCopy.multiDay)}
          title={moveCopy.selection.kind === 'appointment' ? moveCopy.selection.title : 'Событие планера'}
          timezone={moveCopy.selection.timezone || salonTimezone}
          initialStart={moveCopy.selection.start}
          durationMinutes={Math.max(
            15,
            moveCopy.selection.durationMinutes
              ?? Math.round((moveCopy.selection.end.getTime() - moveCopy.selection.start.getTime()) / 60_000),
          )}
          compact={compact}
          busy={moveCopyBusy}
          onClose={() => setMoveCopy(null)}
          onConfirm={async (targets) => {
            if (moveCopy.selection.kind === 'appointment') {
              if (moveCopy.mode === 'copy') await applyAppointmentCopy(targets)
              else if (targets[0]) await applyAppointmentMove(targets[0])
            } else {
              await applyMoveCopyTargets(targets)
            }
          }}
        />
      ) : null}

      {pendingInterval ? (
        <Drawer
          open
          onClose={() => { setPendingInterval(null); setPendingDayOff(false) }}
          title={<div><p className="eyebrow">График</p><h2>{pendingDayOff ? 'Отметить выходной?' : 'Сохранить рабочий интервал?'}</h2></div>}
          label="Подтверждение интервала"
        >
          <div className="stack cal-action-sheet">
            <p>
              {formatRangeInTimezone(
                pendingInterval.start.toISOString(),
                pendingInterval.end.toISOString(),
                salonTimezone,
              )}
            </p>
            <label className="field-check">
              <input
                type="checkbox"
                checked={pendingDayOff}
                onChange={(e) => setPendingDayOff(e.target.checked)}
              />
              <span>Выходной на этот день</span>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saveWorkInterval.isPending}
              onClick={() => saveWorkInterval.mutate({ ...pendingInterval, isDayOff: pendingDayOff })}
            >
              {pendingDayOff ? 'Сохранить выходной' : 'Сохранить рабочий интервал'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => { setPendingInterval(null); setPendingDayOff(false) }}>Отмена</button>
          </div>
        </Drawer>
      ) : null}
    </div>
  )

  if (embedded) return body
  return <main className="page stack calendar-page-root">{body}</main>
}
