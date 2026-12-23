import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import FullCalendar from '@fullcalendar/react'
import dayGridPlugin from '@fullcalendar/daygrid'
import timeGridPlugin from '@fullcalendar/timegrid'
import listPlugin from '@fullcalendar/list'
import interactionPlugin, { type DateClickArg } from '@fullcalendar/interaction'
import luxonPlugin from '@fullcalendar/luxon3'
import ruLocale from '@fullcalendar/core/locales/ru'
import type { DateSelectArg, DatesSetArg, EventClickArg, EventContentArg, EventDropArg, EventInput } from '@fullcalendar/core'
import type { EventResizeDoneArg } from '@fullcalendar/interaction'
import { apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { useCabinet } from '@/shared/lib/cabinet'
import { branchLabel } from '@/shared/lib/branch-label'
import type { BranchCard } from '@/shared/lib/commerce'
import { appointmentStatusLabel, statusBadgeClass } from '@/shared/lib/status'
import { datetimeLocalToIso, formatRangeInTimezone, isoToDatetimeLocal, wallTimeInTimezoneToUtcIso } from '@/shared/lib/time'
import { resolveServiceTimezone } from '@/shared/lib/service-timezone'
import { formatMoney } from '@/shared/lib/money'
import { formatUserError } from '@/shared/lib/app-error'
import { moderationError } from '@/shared/lib/moderation'
import { getCachedMediaUrl, loadMediaBlobUrl } from '@/shared/lib/mediaCache'
import { usePreference } from '@/shared/lib/preferences'
import { AppIcon } from '@/shared/ui/AppIcon'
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
import { CalendarMastersWeek } from '@/pages/CalendarMastersWeek'
import { useCalendarZoom } from '@/pages/calendar-zoom'
import { CalendarOwnerMasterFilter } from '@/pages/CalendarOwnerMasterFilter'
import { CalendarDateNav } from '@/pages/CalendarDateNav'
import { calendarDateFromYmd, shiftCalendarDate } from '@/pages/calendar-period'
import { ownerMasterIdsForBranch } from '@/pages/calendar-owner-masters'
import { CalendarMobile } from '@/pages/CalendarMobile'
import { CalendarBookingDialog } from '@/pages/CalendarBookingDialog'
import { CalendarWorkAppointmentsPanel } from '@/pages/CalendarWorkAppointmentsPanel'
import {
  calendarSlotDate, calendarViewFromQuery, defaultBookingStart, managedBookingBranch, managesSalonBookings,
  type BookingClient, type BookingMaster,
} from '@/pages/calendar-booking'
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
  master_display_name?: string
  client_display_name?: string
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
type BookingDraft = { start: string; masterUserId?: string; manual?: boolean }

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
  const shellRef = useRef<HTMLDivElement | null>(null)
  const { zoom, resetZoom } = useCalendarZoom(shellRef, calendarRef, () => {
    swipeStart.current = null
    suppressSelect.current = true
    suppressEventClick.current = true
  })
  const compact = useCompactCalendar()
  const wasCompact = useRef(compact)
  const isRepPlanner = cabinet.kind === 'supplier_rep' || Boolean(overlayRepId)
  const readOnlyOverlay = Boolean(overlayRepId)
  const basePalette = isRepPlanner ? REP_CATEGORIES : categoriesFor(cabinet.kind)
  const orgID = cabinet.selectedOrg?.organization.id
  const salonBranches = cabinet.selectedOrg?.branches ?? []
  const canViewSalon = !isRepPlanner && managesSalonBookings(cabinet.selectedOrg, cabinet.kind)
  const canViewPersonal = cabinet.kind !== 'client' && cabinet.capabilities.isMaster
  const panelParam = !embedded ? searchParams.get('panel') : null
  const routePanel = panelParam === 'schedule' || panelParam === 'pending' || panelParam === 'archive' ? panelParam : null
  const personalPanel = routePanel === 'archive' || (routePanel === 'pending' && searchParams.get('scope') === 'personal')
  const salonRequested = !embedded && (searchParams.get('scope') === 'salon' || searchParams.has('master')
    || ((panelParam === 'booking' || panelParam === 'pending') && searchParams.get('scope') !== 'personal'))
  const ownerMode = canViewSalon && (!canViewPersonal || (salonRequested && !personalPanel))
  const calendarOrgID = ownerMode ? orgID : undefined
  const blockWriteOrgID = isRepPlanner ? orgID : calendarOrgID
  const canUseOwnSchedule = canViewPersonal || cabinet.capabilities.isPlatformAdmin
  const canEditSchedule = !readOnlyOverlay && (ownerMode || canUseOwnSchedule)

  const viewPrefKey = embedded
    ? 'calendar.view.embedded'
    : compact
      ? 'calendar.view.mobile'
      : 'calendar.view.desktop'
  const defaultView: CalendarViewId = 'timeGridWeek'
  const [savedView, setSavedView] = usePreference<string>(viewPrefKey, defaultView)
  const [displayRangePref, setDisplayRangePref] = usePreference<DisplayRange>('calendar.displayRange', DEFAULT_DISPLAY_RANGE)
  const [rememberedInterval, setRememberedInterval] = usePreference<DisplayRange | null>('calendar.rememberedInterval', null)
  const [lightCalendar, setLightCalendar] = usePreference('calendar.light', false)
  const [navModePref, setNavModePref] = usePreference<CalendarNavMode>('calendar.navMode', 'swipe')
  const navMode: CalendarNavMode = isCalendarNavMode(navModePref) ? navModePref : 'buttons'
  const [rangeDraft, setRangeDraft] = useState<DisplayRange>(displayRangePref)
  const [rangeError, setRangeError] = useState<string | null>(null)
  const routeView = !embedded ? calendarViewFromQuery(searchParams.get('view')) : undefined
  const schedulePanelOpen = routePanel === 'schedule'
  const requestedClient = !embedded ? searchParams.get('client')?.trim() || undefined : undefined
  const requestedBooking = Boolean(requestedClient) || panelParam === 'booking'
  const requestedMaster = !embedded ? searchParams.get('master') : null
  const scheduleTab = parseScheduleTab(searchParams.get('tab'))
  const scheduleStartQ = searchParams.get('start')
  const scheduleEndQ = searchParams.get('end')

  const [range, setRange] = useState(initialRange)
  const [currentView, setCurrentView] = useState<CalendarViewId>(() => routeView ?? normalizeCalendarViewId(savedView, defaultView))
  const [selectedDate, setSelectedDate] = useState(() => new Date())
  const selectedDateRef = useRef(selectedDate)
  selectedDateRef.current = selectedDate
  const [error, setError] = useState<unknown>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [bookingDraft, setBookingDraft] = useState<BookingDraft | null>(null)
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
  const [branchCleared, setBranchCleared] = useState(false)
  const cabinetBranchId = cabinet.selectedBranch?.id ?? ''
  const branchFilter = branchCleared ? '' : cabinetBranchId
  const activeBranchFilter = ownerMode ? branchFilter : ''
  const managedBranch = ownerMode && !branchCleared ? managedBookingBranch(cabinet.selectedOrg, cabinet.selectedBranch, cabinet.kind) : null
  const ownerNeedsBranch = ownerMode && !managedBranch
  // Explicit selections belong to a salon branch; personal mode leaves them in place.
  const [masterSelection, setMasterSelection] = useState<{ orgID?: string; branchId: string; ids: string[] } | null>(null)
  const ownerMasterIds = masterSelection && masterSelection.orgID === orgID && masterSelection.branchId === branchFilter
    ? masterSelection.ids
    : null
  const masterFilter = ownerMode && ownerMasterIds?.length === 1 ? ownerMasterIds[0] : ''
  const staffScheduleTarget = Boolean(calendarOrgID && masterFilter && masterFilter !== user?.id)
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
  const [sheetMasterUserId, setSheetMasterUserId] = useState<string>()
  const [swipeFlash, setSwipeFlash] = useState(false)
  const [intervalMode, setIntervalMode] = useState(false)
  const [intervalStartMin, setIntervalStartMin] = useState<number | null>(null)
  const [intervalEndMin, setIntervalEndMin] = useState<number | null>(null)
  const scrolledOnce = useRef<ReturnType<FullCalendar['getApi']> | null>(null)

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
  }, [embedded, readOnlyOverlay, compact, currentView, ownerMode, ownerNeedsBranch])

  const selectedBranch = cabinet.selectedBranch
  const salonTimezoneForBranch = resolveServiceTimezone(selectedBranch?.timezone, selectedBranch?.city || cabinet.selectedOrg?.organization.city)
  const personalBranchId = cabinet.master?.branch_id
  const knownPersonalBranch = cabinet.orgs.flatMap((o) => o.branches).find((b) => b.id === personalBranchId)
  const personalLocation = useQuery({
    queryKey: ['calendar-personal-branch', personalBranchId],
    queryFn: () => apiRequest<BranchCard>(`/v1/branches/${encodeURIComponent(personalBranchId!)}`, { token: accessToken }),
    enabled: Boolean(accessToken && canViewPersonal && personalBranchId && !knownPersonalBranch),
    retry: false,
  })
  const personalBranch = knownPersonalBranch ?? personalLocation.data
  const personalTimezone = resolveServiceTimezone(personalBranch?.timezone, personalBranch?.city || cabinet.master?.city || user?.city)
  const salonTimezone = ownerMode || isRepPlanner ? salonTimezoneForBranch : personalTimezone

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
    const normalized = routeView ?? normalizeCalendarViewId(savedView, defaultView)
    if (normalized === currentView) return
    setCurrentView(normalized)
    const ownerBoard = ownerMode && !embedded && (normalized === 'timeGridDay' || normalized === 'timeGridWeek')
    if (!ownerBoard && !(compact && (normalized === 'dayGridMonth' || normalized === 'timeGridDay'))) {
      calendarRef.current?.getApi().changeView(normalized)
    } else {
      ensureRangeCovers(selectedDateRef.current)
    }
    // hydrate from preference when it arrives / changes externally
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedView, routeView])

  useEffect(() => {
    setBranchCleared(false)
    setMasterSelection(null)
  }, [orgID, cabinetBranchId])

  function setOwnerMasterIds(ids: string[] | null) {
    setMasterSelection(ids == null ? null : { orgID, branchId: branchFilter, ids })
  }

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
    queryKey: ['calendar-block-services', calendarOrgID, masterFilter],
    queryFn: async () => {
      if (ownerMode && masterFilter) {
        const res = await apiRequest<{ services: Array<{ id: string; name: string }> }>(`/v1/masters/${masterFilter}`, { token: accessToken })
        return res.services ?? []
      }
      if (calendarOrgID) {
        // Salon-wide day board: org published catalog (not a fake shared taxonomy).
        const res = await apiRequest<{ items: Array<{ id: string; name: string }> }>(
          `/v1/services?organization_id=${encodeURIComponent(calendarOrgID)}`,
          { token: accessToken },
        )
        return (res.items ?? []).map((s) => ({ id: s.id, name: s.name }))
      }
      const res = await apiRequest<{ services: Array<{ id: string; name: string }> }>('/v1/me/master', { token: accessToken })
      return res.services ?? []
    },
    enabled: Boolean(accessToken && (ownerMode || canUseOwnSchedule)) && !isRepPlanner,
  })

  const serviceOptions: CalendarServiceOption[] = useMemo(() => {
    if (isRepPlanner) return []
    const list = (calendarServices.data ?? []).map((s) => ({ id: s.id, label: s.name }))
    return [...list, { id: CALENDAR_SERVICE_OTHER, label: 'Прочее' }]
  }, [calendarServices.data, isRepPlanner])

  const workModes = useQuery({
    queryKey: ['calendar-work-modes', calendarOrgID, masterFilter, range.from, range.to],
    queryFn: () => {
      const qs = new URLSearchParams({ from: range.from, to: range.to })
      if (calendarOrgID) qs.set('organization_id', calendarOrgID)
      if (masterFilter) qs.set('master_user_id', masterFilter)
      return apiRequest<{ items: Array<{ id: string; mode: string; mode_label: string; starts_at: string; ends_at: string; location_label?: string; master_user_id: string }> }>(
        `${ownerMode ? '/v1/calendar/work-mode-intervals' : '/v1/me/work-mode-intervals'}?${qs.toString()}`,
        { token: accessToken },
      )
    },
    enabled: Boolean(accessToken && (ownerMode ? masterFilter : canUseOwnSchedule || isRepPlanner)),
  })

  const appointments = useQuery({
    queryKey: ['calendar-appointments', calendarOrgID, activeBranchFilter, range.from, range.to, user?.id],
    queryFn: () => {
      if (!calendarOrgID) {
        return apiRequest<{ items: Appointment[] }>(
          `/v1/appointments/mine?role=master&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`,
          { token: accessToken },
        )
      }
      const qs = new URLSearchParams({
        organization_id: calendarOrgID,
        from: range.from,
        to: range.to,
      })
      if (activeBranchFilter) qs.set('branch_id', activeBranchFilter)
      return apiRequest<{ items: Appointment[] }>(
        `/v1/calendar/appointments?${qs.toString()}`,
        { token: accessToken },
      )
    },
    enabled: Boolean(accessToken && !ownerNeedsBranch && (ownerMode || canUseOwnSchedule)) && !isRepPlanner,
    // Keep smooth date paging for a master, without carrying salon rows into personal mode.
    placeholderData: (data, previous) => !calendarOrgID && previous?.queryKey[1] === undefined && previous?.queryKey[5] === user?.id
      ? data : undefined,
  })

  const blocks = useQuery({
    queryKey: ['planner-blocks', range.from, range.to, calendarOrgID ?? '', user?.id],
    queryFn: () => apiRequest<{ items: PlannerBlock[] }>(
      `/v1/planner/blocks?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}${calendarOrgID ? `&organization_id=${calendarOrgID}` : ''}`,
      { token: accessToken },
    ),
    enabled: Boolean(accessToken),
    placeholderData: (data, previous) => previous?.queryKey[3] === (calendarOrgID ?? '') && previous?.queryKey[4] === user?.id ? data : undefined,
  })
  const recentTitles = useQuery({
    queryKey: ['planner-blocks', 'titles', user?.id, calendarOrgID ?? ''],
    queryFn: () => apiRequest<{ items: string[] }>(
      `/v1/planner/titles${calendarOrgID ? `?organization_id=${encodeURIComponent(calendarOrgID)}` : ''}`,
      { token: accessToken },
    ),
    enabled: Boolean(accessToken && (editorOpen || selected?.kind === 'block')),
    retry: false,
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
    enabled: Boolean(accessToken && canViewSalon),
  })

  const clients = useQuery({
    queryKey: ['calendar-clients', calendarOrgID, user?.id],
    queryFn: () =>
      apiRequest<{ items: BookingClient[] }>(
        `/v1/clients/mine${calendarOrgID ? `?organization_id=${calendarOrgID}` : ''}`,
        { token: accessToken },
      ),
    enabled: Boolean(accessToken && (ownerMode || canUseOwnSchedule)) && !isRepPlanner,
  })

  const hoursMaster = ownerMode ? masterFilter : user?.id
  const hours = useQuery({
    queryKey: ['calendar-hours', calendarOrgID, hoursMaster],
    queryFn: () => apiRequest<{ items: HoursItem[] }>(
      staffScheduleTarget
        ? `/v1/calendar/working-hours?organization_id=${calendarOrgID}&master_user_id=${masterFilter}`
        : '/v1/me/working-hours',
      { token: accessToken },
    ),
    enabled: Boolean(accessToken && canEditSchedule && hoursMaster),
  })
  const exceptions = useQuery({
    queryKey: ['calendar-exceptions', calendarOrgID, hoursMaster, range.from, range.to, salonTimezone],
    queryFn: () => {
      const fromDay = zonedYmd(new Date(range.from), salonTimezone)
      const toDay = zonedYmd(new Date(range.to), salonTimezone)
      const qs = staffScheduleTarget
        ? `/v1/calendar/schedule-exceptions?organization_id=${calendarOrgID}&master_user_id=${masterFilter}&from=${fromDay}&to=${toDay}`
        : `/v1/me/schedule-exceptions?from=${fromDay}&to=${toDay}`
      return apiRequest<{ items: ExceptionItem[] }>(qs, { token: accessToken })
    },
    enabled: Boolean(accessToken && canEditSchedule && hoursMaster),
  })

  const staffMasters = useMemo(
    () => (staff.data?.items ?? []).filter((m) => m.status === 'active' && m.role === 'master'),
    [staff.data],
  )
  const activeBookingStaff = useMemo(
    () => (staff.data?.items ?? []).filter((member) => member.status === 'active' && ['master', 'owner', 'admin'].includes(member.role))
      .map((member) => member.user_id),
    [staff.data],
  )
  const masterIDs = useMemo(() => {
    const fromAppts = (appointments.data?.items ?? []).map((a) => a.master_user_id)
    const self = canViewSalon && canViewPersonal && user?.id ? [user.id] : []
    return [...new Set([...activeBookingStaff, ...fromAppts, ...self].filter(Boolean))].sort()
  }, [appointments.data, activeBookingStaff, canViewSalon, canViewPersonal, user?.id])

  const masters = useQuery({
    queryKey: ['calendar-master-names', orgID, user?.id, masterIDs.join(',')],
    queryFn: async () => {
      const entries = await Promise.all(masterIDs.map(async (id) => {
        try {
          const res = await apiRequest<{ master: {
            id?: string
            display_name: string
            photo_media_id?: string | null
            organization_id?: string | null
            branch_id?: string | null
            published?: boolean
          } }>(`/v1/masters/${id}`, { token: accessToken })
          let photoUrl: string | null = null
          const photoId = res.master.photo_media_id
          if (photoId) {
            photoUrl = getCachedMediaUrl(photoId) ?? (await loadMediaBlobUrl(photoId).catch(() => null))
          }
          return [id, {
            name: res.master.display_name,
            photoUrl,
            profileId: res.master.id ?? '',
            organizationId: res.master.organization_id ?? '',
            branchId: res.master.branch_id ? String(res.master.branch_id) : '',
            published: res.master.published !== false,
          }] as const
        } catch {
          const member = staffMasters.find((m) => m.user_id === id)
          return [id, { name: staffRoleLabel(member?.role), photoUrl: null, profileId: '', organizationId: '', branchId: '', published: false }] as const
        }
      }))
      return Object.fromEntries(entries)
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
    // Owner Day/Week: only profiles with explicit branch_id === selected branch.
    // Unknown / unloaded branch_id are excluded (no temporary cross-branch leak).
    const scopedIds = ownerMode && branchFilter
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

  useEffect(() => {
    if (!requestedMaster || !ownerMode || !branchMasterCols.some((master) => master.userId === requestedMaster)) return
    setMasterSelection({ orgID, branchId: branchFilter, ids: [requestedMaster] })
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous)
      next.delete('master')
      next.set('scope', 'salon')
      return next
    }, { replace: true })
  }, [requestedMaster, ownerMode, branchMasterCols, orgID, branchFilter, setSearchParams])
  const focusedMaster = masterFilter ? masterCols.find((m) => m.userId === masterFilter) : undefined
  const salonBookingScope = managedBranch && calendarOrgID ? {
    organizationId: calendarOrgID,
    branchId: managedBranch.id,
    label: branchLabel(managedBranch, salonBranches),
  } : undefined
  const bookingMasters: BookingMaster[] = ownerMode
    ? [...new Set([...activeBookingStaff, ...(canViewPersonal && user?.id ? [user.id] : [])])]
      .flatMap((userId) => {
        const info = masters.data?.[userId]
        return info?.profileId && info.published && info.branchId === managedBranch?.id
          && info.organizationId === salonBookingScope?.organizationId
          ? [{ userId, name: info.name }]
          : []
      })
    : canViewPersonal && user?.id && cabinet.master?.id
      ? [{ userId: user.id, name: cabinet.master.display_name || user.display_name }]
      : []
  const canBook = !embedded && !isRepPlanner && !readOnlyOverlay && bookingMasters.length > 0
    && (ownerMode ? Boolean(salonBookingScope && managedBranch?.active !== false)
      : personalBranch?.active !== false && !personalLocation.isLoading)
  const canLogVisit = !embedded && !ownerMode && !isRepPlanner && !readOnlyOverlay && bookingMasters.length > 0
  const canAccessWorkPanel = !embedded && !isRepPlanner && (ownerMode ? Boolean(salonBookingScope) : canViewPersonal)
  // The working archive is personal: this list endpoint returns records hidden by the assigned master.
  const canAccessWorkArchive = canAccessWorkPanel && !ownerMode

  // Drop owner filter ids that are no longer in the selected branch (keep explicit arrays; do not collapse to «Все»).
  useEffect(() => {
    if (!ownerMode || ownerMasterIds == null || staff.isLoading || !masters.isSuccess) return
    const allowed = new Set(branchMasterCols.map((m) => m.userId))
    const next = ownerMasterIds.filter((id) => allowed.has(id))
    if (next.length === ownerMasterIds.length) return
    setMasterSelection({ orgID, branchId: branchFilter, ids: next })
  }, [ownerMode, ownerMasterIds, branchMasterCols, orgID, branchFilter, staff.isLoading, masters.isSuccess])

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
  const bookingClients = useMemo(() => {
    const byId = new Map((clients.data?.items ?? []).map((client) => [client.user_id, client]))
    if (ownerMode && activeBranchFilter) {
      // Department calendar already has permission-filtered client names, even if a card has not been opened yet.
      for (const appointment of appointments.data?.items ?? []) {
        if (appointment.branch_id !== activeBranchFilter || !appointment.client_user_id || !appointment.client_display_name
          || byId.has(appointment.client_user_id)) continue
        byId.set(appointment.client_user_id, { user_id: appointment.client_user_id, display_name: appointment.client_display_name })
      }
    }
    return [...byId.values()].sort((a, b) => a.display_name.localeCompare(b.display_name, 'ru'))
  }, [clients.data, ownerMode, activeBranchFilter, appointments.data])

  const events: EventInput[] = useMemo(() => {
    const out: EventInput[] = []
    const ownerAllow = ownerMode && ownerMasterIds != null ? new Set(ownerMasterIds) : null
    function masterAllowed(userId: string | undefined) {
      if (ownerAllow) return Boolean(userId && ownerAllow.has(userId))
      return ownerMode || isRepPlanner || !userId || userId === user?.id
    }
    for (const a of appointments.data?.items ?? []) {
      if (activeBranchFilter && a.branch_id !== activeBranchFilter) continue
      if (!masterAllowed(a.master_user_id)) continue
      if (!ownerMode && a.master_user_id !== user?.id) continue
      const masterName = a.master_display_name || masters.data?.[a.master_user_id]?.name || staffRoleLabel('master')
      const clientName = a.client_display_name || clientNames[a.client_user_id] || ''
      const terminal = isTerminalStatus(a.status)
      const own = !readOnlyOverlay && (a.master_user_id === user?.id
        || (ownerMode && managedBranch?.active !== false && Boolean(managedBranch && a.branch_id === managedBranch.id)))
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
  }, [appointments.data, blocks.data, fieldTasks.data, exceptions.data, workModes.data, ownerMasterIds, activeBranchFilter, masters.data, palette, serviceOptions, clientNames, visitNames, managedBranch, readOnlyOverlay, user?.id, ownerMode, isRepPlanner])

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
        organization_id: blockWriteOrgID,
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
      if (!canEditSchedule || (ownerMode && !focusedMaster)) throw new Error('Выберите календарь одного мастера')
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
      if (staffScheduleTarget) {
        return apiRequest(
          `/v1/calendar/schedule-exceptions?organization_id=${calendarOrgID}&master_user_id=${masterFilter}`,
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
    const scroller = wrapRef.current?.querySelector('.fc-scroller-liquid-absolute, .fc-scroller-liquid') as HTMLElement | null
    if (scroller) scrollPreserve.current = scroller.scrollTop
  }

  function restoreScroll() {
    const top = scrollPreserve.current
    if (top == null) return
    requestAnimationFrame(() => {
      const scroller = wrapRef.current?.querySelector('.fc-scroller-liquid-absolute, .fc-scroller-liquid') as HTMLElement | null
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
      if (event.pointerType === 'touch' && !event.isPrimary) {
        clear()
        return
      }
      suppressSelect.current = false
      suppressEventClick.current = false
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
      const col = [...root.querySelectorAll<HTMLElement>('.fc-timegrid-col[data-date]')].find((cell) => {
        const bounds = cell.getBoundingClientRect()
        return event.clientX >= bounds.left && event.clientX < bounds.right
      })
      const ymd = col?.dataset.date ?? zonedYmd(selectedDate, salonTimezone)
      const startMin = parseHHMM(time.slice(0, 5))
      const start = startMin !== null ? calendarSlotDate(ymd, startMin, salonTimezone) : null
      if (!start) return
      arm(event, () => {
        suppressSelect.current = true
        setSheetSlot(start)
        setSheetMasterUserId(masterFilter || undefined)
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
  }, [embedded, readOnlyOverlay, compact, currentView, ownerMode, ownerNeedsBranch, selectedDate, salonTimezone, masterFilter, events])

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

  function openCalendarSettings(event: ReactMouseEvent<HTMLButtonElement>) {
    // Safari doesn't focus buttons on pointer activation; the drawer restores this opener.
    event.currentTarget.focus({ preventScroll: true })
    setSettingsOpen(true)
  }

  function openSchedulePanel(tab: ScheduleEditorTab = 'hours', slot?: Date | null) {
    if (!canEditSchedule || embedded) return
    if (ownerMode && !focusedMaster) {
      toast.error('Выберите одного мастера в фильтре, чтобы открыть его график')
      return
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

  function setWorkPanel(panel?: 'pending' | 'archive') {
    const next = new URLSearchParams(searchParams)
    if (panel) {
      next.set('panel', panel)
      if (panel === 'pending' && canViewSalon && !ownerMode) next.set('scope', 'personal')
    } else {
      next.delete('panel')
      if (ownerMode && canViewPersonal) next.set('scope', 'salon')
      else next.delete('scope')
    }
    setSearchParams(next, { replace: true })
  }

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
    const anchor = info.view.calendar.getDate()
    selectedDateRef.current = anchor
    setSelectedDate(anchor)
    const next = { from: info.start.toISOString(), to: info.end.toISOString() }
    setRange((current) => current.from === next.from && current.to === next.to ? current : next)
    restoreScroll()
  }

  function onDateClick(info: DateClickArg) {
    if (suppressSelect.current || readOnlyOverlay || embedded || intervalMode) return
    if (info.allDay) {
      goToDate(calendarDateFromYmd(info.dateStr.slice(0, 10), salonTimezone))
      changeView('timeGridDay')
      return
    }
    if (isRepPlanner) openCreateAt(info.date)
    else openBookingAt(info.date, masterFilter || undefined)
  }

  function onSelectSlot(info: DateSelectArg) {
    if (suppressSelect.current) {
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
    if (routeView) {
      const next = new URLSearchParams(searchParams)
      next.delete('view')
      setSearchParams(next, { replace: true })
    }
    const ownerBoardView = ownerMode && !embedded && (id === 'timeGridDay' || id === 'timeGridWeek')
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
    const api = calendarRef.current?.getApi()
    if (api) api.gotoDate(date)
    else ensureRangeCovers(date)
  }

  function flashSwipe() {
    if (prefersReducedMotion()) return
    setSwipeFlash(true)
    window.setTimeout(() => setSwipeFlash(false), 180)
  }

  function shiftPeriod(delta: number) {
    goToDate(shiftCalendarDate(selectedDateRef.current, salonTimezone, currentView, delta))
    flashSwipe()
  }

  function shiftDay(delta: number) {
    const base = calendarRef.current?.getApi()?.getDate() ?? selectedDateRef.current
    goToDate(shiftCalendarDate(base, salonTimezone, 'timeGridDay', delta))
    flashSwipe()
  }

  function openCreateAt(date: Date, masterUserId?: string) {
    if (readOnlyOverlay) return
    setBlockTitle('')
    setCreateOwnerUserId(masterUserId?.trim() || '')
    const ymd = zonedYmd(date, salonTimezone)
    const [year, month, day] = ymd.split('-').map(Number)
    const hoursToday = (hours.data?.items ?? []).find((h) => h.weekday === weekdayIndex(date, salonTimezone))
    const workStart = hoursToday ? hoursToday.start_minute : 10 * 60
    const workEnd = hoursToday ? hoursToday.end_minute : 19 * 60
    const clockMin = minutesFromMidnight(date, salonTimezone)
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

  function toolbarBookingStart(date: Date) {
    const hoursOnDate = (hours.data?.items ?? []).find((item) => item.weekday === weekdayIndex(date, salonTimezone))
    return defaultBookingStart(date, salonTimezone, hoursOnDate?.start_minute ?? 10 * 60, hoursOnDate?.end_minute ?? 19 * 60)
  }

  function openBookingAt(date?: Date, masterUserId?: string) {
    if (isRepPlanner && !readOnlyOverlay) {
      openCreateAt(date ?? selectedDate)
      return
    }
    if (!canBook || (masterUserId && !bookingMasters.some((master) => master.userId === masterUserId))) return
    setBookingDraft({
      start: date ? isoToDatetimeLocal(date.toISOString(), salonTimezone) : toolbarBookingStart(selectedDate),
      masterUserId: masterUserId || bookingMasters.find((master) => master.userId === masterFilter)?.userId,
    })
  }

  function closeBooking() {
    setBookingDraft(null)
    if (!requestedBooking) return
    const next = new URLSearchParams(searchParams)
    next.delete('client')
    if (panelParam === 'booking') next.delete('panel')
    if (ownerMode && canViewPersonal) next.set('scope', 'salon')
    setSearchParams(next, { replace: true })
  }

  function openMasterCalendar(masterUserId: string) {
    setOwnerMasterIds([masterUserId])
  }

  function selectCalendar(personal: boolean) {
    if (personal === !ownerMode) return
    // Keep the selected civil date when changing to a calendar in another time zone.
    const date = calendarDateFromYmd(zonedYmd(selectedDateRef.current, salonTimezone), personal ? personalTimezone : salonTimezoneForBranch)
    selectedDateRef.current = date
    setSelectedDate(date)
    ensureRangeCovers(date)
    resetIntervalSelection()
    setBookingDraft(null)
    setCreateOwnerUserId('')
    setBlockStart('')
    setBlockEnd('')
    setBlockCat(CALENDAR_SERVICE_OTHER)
    setError(null)
    const next = new URLSearchParams(searchParams)
    next.delete('master')
    if (personal) next.delete('scope')
    else next.set('scope', 'salon')
    setSearchParams(next, { replace: true })
  }

  function selectBranch(id: string) {
    setBranchCleared(!id)
    setOwnerMasterIds(null)
    setBookingDraft(null)
    if (!id) return
    const branch = salonBranches.find((b) => b.id === id)
    if (!branch) return
    const timezone = resolveServiceTimezone(branch.timezone, branch.city || cabinet.selectedOrg?.organization.city)
    const date = calendarDateFromYmd(zonedYmd(selectedDateRef.current, salonTimezone), timezone)
    selectedDateRef.current = date
    setSelectedDate(date)
    ensureRangeCovers(date)
    setCreateOwnerUserId('')
    setBlockStart('')
    setBlockEnd('')
    setBlockCat(CALENDAR_SERVICE_OTHER)
    cabinet.setSelectedBranchId(id)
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
    const board = target?.closest<HTMLElement>('.cal-masters-scroll, .cal-masters-week-scroll')
    if (
      !e.isPrimary || (board && board.scrollWidth > board.clientWidth + 1) ||
      target?.closest('[data-overlay]') ||
      target?.closest('.fc-event') ||
      target?.closest('.fc-event-resizer') ||
      target?.closest('.cal-resize-handle') ||
      target?.closest('.cal-slot-event-shell') ||
      target?.closest('.cal-masters-event-shell') ||
      target?.closest('button:not(.cal-slot-body, .cal-slot-time, .cal-masters-week-day-head)') ||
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
    suppressSelect.current = true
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
          organization_id: blockWriteOrgID,
          owner_user_id: ownerMode ? ctx.selection.ownerUserId || undefined : undefined,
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

  const ownerBranchProfilesPending = ownerMode && Boolean(branchFilter) && (staff.isLoading || masters.isLoading)
  const loading = appointments.isLoading || blocks.isLoading || hours.isLoading || ownerBranchProfilesPending
  // Owner day/week: multi-master boards (also correct for a single master column).
  const showMastersDay = ownerMode && !embedded && !ownerNeedsBranch && currentView === 'timeGridDay'
  const showMastersWeek = ownerMode && !embedded && !ownerNeedsBranch && currentView === 'timeGridWeek'
  const showOwnerBoard = showMastersDay || showMastersWeek
  // Phone day + month: reference list / month grid. List/week keep FullCalendar unless owner board.
  const showMobileDayList = compact && !ownerNeedsBranch && (currentView === 'timeGridDay' || currentView === 'dayGridMonth') && !showOwnerBoard
  const showFullCalendar = !showMobileDayList && !showOwnerBoard && !ownerNeedsBranch
  const showMobileFc = compact && showFullCalendar
  const apptId = selected?.kind === 'appointment' && selected.id.startsWith('appt:') ? selected.id.slice(5) : ''

  useEffect(() => {
    if (!showFullCalendar) return
    const api = calendarRef.current?.getApi()
    if (!api) return
    api.setOption('slotMinTime', slotMinTime)
    api.setOption('slotMaxTime', slotMaxTime)
  }, [showFullCalendar, slotMinTime, slotMaxTime])

  useEffect(() => {
    const wrap = wrapRef.current
    if (!showFullCalendar || !wrap) return
    let frame = 0
    const resize = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => calendarRef.current?.getApi().updateSize())
    }
    resize()
    // The sidebar and toolbar can resize the workspace without a window resize.
    // Embedded calendars size their container from their content; don't observe that feedback loop.
    const observer = !embedded && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
    observer?.observe(wrap)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [embedded, showFullCalendar, currentView])

  useEffect(() => {
    if (loading || !showFullCalendar || !currentView.startsWith('timeGrid')) return
    const calendar = calendarRef.current?.getApi()
    if (!calendar || scrolledOnce.current === calendar) return
    // FullCalendar can position 15-minute offsets between its 30-minute rows.
    // scrollIntoView would also move the surrounding page and toolbar.
    const frame = requestAnimationFrame(() => {
      if (calendarRef.current?.getApi() !== calendar) return
      scrolledOnce.current = calendar
      const minutes = Math.max(0, minutesFromMidnight(new Date(), salonTimezone) - 30)
      calendar.scrollToTime({ minutes: Math.floor(minutes / 15) * 15 })
    })
    return () => cancelAnimationFrame(frame)
  }, [loading, showFullCalendar, salonTimezone, currentView, calendarOrgID])

  const titleSuggestions = useMemo(() => {
    const fromCats = palette.map((c) => c.label)
    const fromHistory = (blocks.data?.items ?? []).map((b) => String(b.title || '').trim()).filter(Boolean)
    const defaults = ['Личное время', 'Перерыв', 'Задача', 'Доставка', 'Встреча']
    const seen = new Set<string>()
    const out: string[] = []
    const services = (calendarServices.data ?? []).map(service => service.name)
    for (const t of [...(recentTitles.data?.items ?? []), ...fromHistory, ...services, ...fromCats, ...defaults]) {
      const key = t.toLocaleLowerCase('ru')
      if (!t || seen.has(key)) continue
      seen.add(key)
      out.push(t)
    }
    return out
  }, [recentTitles.data, palette, blocks.data?.items, calendarServices.data])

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

  const calendarTitle = ownerMode ? focusedMaster?.name ?? 'Календарь салона' : 'Мой календарь'
  const canPlan = !readOnlyOverlay && !ownerNeedsBranch && (ownerMode || canUseOwnSchedule || isRepPlanner)
  const canSetWorkTime = canEditSchedule && (!ownerMode || Boolean(focusedMaster))
  const canOpenCalendarArchive = routePanel === 'archive' && canAccessWorkArchive
  const canOpenCalendarPending = routePanel === 'pending' && canAccessWorkPanel
  const routePanelOpen = canOpenCalendarArchive || canOpenCalendarPending || (schedulePanelOpen && canEditSchedule)
  const visibleBooking: BookingDraft | null = routePanelOpen || settingsOpen ? null : bookingDraft ?? (requestedBooking && canBook
    ? { start: toolbarBookingStart(selectedDate), masterUserId: focusedMaster?.userId }
    : null)
  const settingsPanel = (
    <div className="stack calendar-color-settings" data-testid="calendar-settings">
      {canViewSalon && canViewPersonal && (
        <div className="calendar-view-tabs" role="group" aria-label="Чей календарь" data-testid="calendar-perspective">
          <button type="button" className="cal-view-tab" aria-pressed={ownerMode} onClick={() => selectCalendar(false)}>
            Календарь салона
          </button>
          <button type="button" className="cal-view-tab" aria-pressed={!ownerMode} onClick={() => selectCalendar(true)}>
            Мой календарь
          </button>
        </div>
      )}
      <div className="calendar-view-tabs" role="group" aria-label="Режим календаря" data-testid="calendar-view-tabs">
        {CALENDAR_VIEW_OPTIONS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className="cal-view-tab"
            aria-pressed={currentView === id}
            onClick={() => changeView(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {ownerMode && (cabinet.kind === 'chain_owner' || salonBranches.length > 1) && (
        <div className="field">
          <label htmlFor="cal-branch-filter">Филиал</label>
          <select
            id="cal-branch-filter"
            className="location-select cal-branch-filter"
            data-testid="calendar-branch-switcher"
            value={branchFilter}
            onChange={(e) => selectBranch(e.target.value)}
          >
            <option value="">Выберите филиал</option>
            {salonBranches.map((b) => <option key={b.id} value={b.id}>{branchLabel(b, salonBranches)}</option>)}
          </select>
        </div>
      )}
      {ownerMode && selectedBranch && !ownerNeedsBranch ? (
        <p className="muted" data-testid="calendar-branch-timezone">
          {branchLabel(selectedBranch, salonBranches)} · Часовой пояс: {salonTimezone}
        </p>
      ) : null}
      {ownerMode && !embedded && !ownerNeedsBranch && (
        <CalendarOwnerMasterFilter masters={branchMasterCols} selectedIds={ownerMasterIds} onChange={setOwnerMasterIds} loading={ownerBranchProfilesPending} />
      )}

      {!embedded && canEditSchedule && (
        <div className="stack cal-settings-schedule">
          <div className="row wrap gap">
            <button
              className="btn btn-secondary"
              type="button"
              data-testid="settings-open-schedule"
              disabled={ownerMode && !focusedMaster}
              onClick={() => {
                setSettingsOpen(false)
                openSchedulePanel('hours')
              }}
            >
              Установка графика
            </button>
            {!ownerMode || focusedMaster ? (
              <Link
                className="btn btn-secondary"
                to={ownerMode && focusedMaster ? `/masters/${focusedMaster.userId}` : '/master'}
                onClick={() => setSettingsOpen(false)}
              >
                Профиль мастера
              </Link>
            ) : null}
          </div>
          {ownerMode && !focusedMaster && <p className="muted">Чтобы открыть график, выберите одного мастера.</p>}
        </div>
      )}

      {!embedded && (canPlan || canLogVisit || canAccessWorkArchive) && (
        <div className="row gap wrap" aria-label="Рабочие действия">
          {canPlan && (
            <button type="button" className="btn btn-secondary" data-testid="calendar-add-block" onClick={() => {
              setSettingsOpen(false)
              setError(null)
              openCreateAt(selectedDate, masterFilter || undefined)
            }}>Создать блок</button>
          )}
          {canLogVisit && (
            <button type="button" className="btn btn-secondary" data-testid="calendar-log-visit" onClick={() => {
              setSettingsOpen(false)
              setBookingDraft({ start: isoToDatetimeLocal(new Date(Date.now() - 3_600_000).toISOString(), salonTimezone), manual: true })
            }}>Внести завершённый визит</button>
          )}
          {canAccessWorkArchive && (
            <button type="button" className="btn btn-secondary" data-testid="appointments-archive-toggle" onClick={() => {
              setSettingsOpen(false)
              setWorkPanel('archive')
            }}>Архив записей</button>
          )}
        </div>
      )}

      <div className="cal-settings-heading">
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

      <div className="row wrap gap">
        <button type="button" className="btn btn-secondary" aria-pressed={lightCalendar}
          data-testid="calendar-light" onClick={() => setLightCalendar(value => !value)}>
          {lightCalendar ? '✓ ' : ''}Светлый календарь
        </button>
        {zoom !== 1 && <button type="button" className="btn btn-secondary" onClick={resetZoom}>
          Сбросить масштаб ({Math.round(zoom * 100)}%)
        </button>}
      </div>
      <div className="cal-settings-heading">
        <strong>Навигация</strong>
        <p className="muted">Разведите два пальца на сетке, чтобы увеличить высоту часа.</p>
        <p className="muted">В режиме недели свайп сдвигает календарь на 7 дней от выбранной даты.</p>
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
    </div>
  )

  const body = (
    <div
      className={`stack calendar-shell ${showMobileDayList ? 'is-mobile-day' : ''} ${showMobileFc ? 'is-mobile-fc' : ''} ${showMastersDay ? 'is-masters-day' : ''} ${showMastersWeek ? 'is-masters-week' : ''} ${currentView === 'timeGridWeek' && !showMastersWeek ? 'is-fc-week' : ''} ${embedded ? 'is-embedded' : ''} ${swipeFlash ? 'is-swipe-transition' : ''} ${navMode === 'swipe' ? 'is-nav-swipe' : 'is-nav-buttons'}`}
      data-calendar-theme={lightCalendar ? 'light' : undefined}
      ref={shellRef}
      onPointerDown={onPointerDownSwipe}
      onPointerMove={onPointerMoveSwipe}
      onPointerUp={onPointerUpSwipe}
      onPointerCancel={() => { swipeStart.current = null }}
    >
      <div className="calendar-chrome calendar-toolbar-sticky">
        <div className="cal-toolbar-main">
          {!embedded && <h1 className="calendar-page-title" title={calendarTitle}>{calendarTitle}</h1>}
          <CalendarDateNav
            date={selectedDate}
            timezone={salonTimezone}
            view={currentView}
            contextLabel={!embedded ? calendarTitle : undefined}
            onSelectDate={goToDate}
            onShift={shiftPeriod}
          />
          <div className="cal-toolbar-actions">
            <button
              className="btn btn-secondary btn-icon calendar-settings-trigger"
              type="button"
              aria-label="Вид, фильтры и настройки календаря"
              title="Вид, фильтры и настройки календаря"
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              data-testid="calendar-open-settings"
              onClick={openCalendarSettings}
            >
              <AppIcon name="settings" size={18} />
            </button>
            {!embedded && !readOnlyOverlay && !ownerNeedsBranch && (isRepPlanner || ownerMode || canViewPersonal) && (
              <button
                className="btn btn-primary btn-compact cal-new-event"
                type="button"
                aria-label={isRepPlanner ? '+ Событие' : '+ Запись'}
                title={!isRepPlanner && !canBook ? 'Для записи нужен доступный мастер' : undefined}
                disabled={!isRepPlanner && !canBook}
                data-testid="calendar-new-booking"
                onClick={() => openBookingAt()}
              >
                <AppIcon name="plus" size={17} /> <span>{isRepPlanner ? 'Событие' : 'Запись'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {!routePanelOpen && requestedBooking && !canBook && cabinet.ready && !ownerNeedsBranch && !staff.isLoading && !masters.isLoading && (
        <p className="state-box" role="status">Нельзя открыть новую запись: нет доступного мастера в выбранном календаре.</p>
      )}
      {!editorOpen && !selected ? <ErrorBanner error={error} fallbackTitle="Не удалось изменить расписание" /> : null}
      {moving ? <p className="muted" aria-live="polite">Сохраняем перенос…</p> : null}
      {intervalMode ? <p className="state-box">Выберите начало и конец интервала, затем сохраните</p> : null}

      {rangeExtendedHint ? (
        <p className="calendar-outside-hint muted" role="status">{rangeExtendedHint}</p>
      ) : null}

      {showMobileDayList ? (
        <CalendarMobile
          slotPx={Math.round(56 * zoom)}
          events={events}
          timezone={salonTimezone}
          selectedDate={selectedDate}
          hours={hours.data?.items ?? []}
          exceptions={exceptions.data?.items ?? []}
          loading={loading}
          moving={moving}
          monthMode={currentView === 'dayGridMonth'}
          showDayStrip={embedded}
          intervalSelecting={intervalMode}
          intervalStartMin={intervalStartMin}
          intervalEndMin={intervalEndMin}
          onSelectDate={(d) => {
            goToDate(d)
            if (currentView === 'dayGridMonth') changeView('timeGridDay')
          }}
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
          onCreateSlot={readOnlyOverlay ? undefined : embedded ? openCreateAt : canBook || isRepPlanner ? openBookingAt : undefined}
          onCreateEvent={canPlan ? openCreateAt : undefined}
          onLongPressEmpty={readOnlyOverlay ? undefined : (d) => {
            setSheetSlot(d)
            setSheetMasterUserId(undefined)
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
          title={salonBranches.length ? 'Выберите филиал' : 'Нет доступных филиалов'}
          text="Календарь салона показывает расписание выбранного филиала."
          action={salonBranches.length ? (
            <button className="btn btn-secondary" type="button" data-testid="calendar-pick-branch" onClick={openCalendarSettings}>
              Выбрать филиал
            </button>
          ) : undefined}
        />
      ) : null}

      {showMastersDay ? (
        <CalendarMastersDay
          zoom={zoom}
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
          onCreateSlot={canBook ? openBookingAt : undefined}
          canCreateSlot={(id) => bookingMasters.some((master) => master.userId === id)}
          onMasterClick={openMasterCalendar}
          compact={compact}
        />
      ) : null}

      {showMastersWeek ? (
        <CalendarMastersWeek
          masters={masterCols}
          events={events}
          timezone={salonTimezone}
          weekStart={selectedDate}
          loading={loading || appointments.isFetching}
          onEventClick={(id) => {
            openEventById(id)
            setSheet(null)
          }}
          onMasterClick={openMasterCalendar}
          onCreateDay={canBook ? (day, masterId) => {
            const date = calendarSlotDate(day, 10 * 60, salonTimezone)
            if (date) openBookingAt(date, masterId)
          } : undefined}
          canCreateDay={(id) => bookingMasters.some((master) => master.userId === id)}
        />
      ) : null}

      {showFullCalendar && !loading && canEditSchedule && hours.data?.items?.length === 0 && events.length === 0 ? (
        <EmptyState
          title="Рабочий график пока не задан"
          text="Календарь покажет рабочие часы после того, как мастер сохранит расписание."
          action={(
            <button className="btn btn-secondary" type="button" onClick={openCalendarSettings}>
              Настройки календаря
            </button>
          )}
        />
      ) : null}

      {showFullCalendar ? (
      <div
        className="calendar-wrap"
        ref={wrapRef}
        aria-busy={loading || undefined}
        style={{ ['--cal-slot-min-height' as string]: `${Math.round((compact ? 44 : 52) * zoom)}px` } as CSSProperties}
      >
        <FullCalendar
          key={`${salonTimezone}-${calendarOrgID ?? 'self'}`}
          ref={calendarRef}
          plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin, luxonPlugin]}
          initialView={currentView}
          views={{
            timeGridWeek: { dateAlignment: 'day', dateIncrement: { days: 7 } },
            listWeek: { dateAlignment: 'day', dateIncrement: { days: 7 } },
          }}
          initialDate={selectedDate}
          headerToolbar={false}
          dayHeaderFormat={compact ? { weekday: 'short', day: 'numeric' } : undefined}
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
          scrollTimeReset={false}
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
            if (suppressSelect.current) return false
            interacting.current = true
            return true
          }}
          unselect={() => { interacting.current = false }}
          eventDrop={onDrop}
          eventResize={onResize}
          eventClick={onEventClick}
          dateClick={onDateClick}
          select={onSelectSlot}
          datesSet={onDatesSet}
          eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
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

      <Drawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Вид, фильтры и настройки"
        className="calendar-controls-overlay"
        panelClassName="calendar-controls-panel"
      >
        {settingsPanel}
      </Drawer>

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
          {canBook && (!sheetMasterUserId || bookingMasters.some((master) => master.userId === sheetMasterUserId)) && (
            <button type="button" className="btn btn-primary"
              onClick={() => { setSheet(null); openBookingAt(sheetSlot ?? undefined, sheetMasterUserId) }}>
              Добавить запись
            </button>
          )}
          {canSetWorkTime && (
            <>
              <button type="button" className="btn btn-secondary"
                onClick={() => { setSheet(null); openSchedulePanel('hours', sheetSlot) }}>
                Установить график
              </button>
              <button type="button" className="btn btn-secondary" disabled={saveWorkInterval.isPending || !sheetSlot}
                onClick={() => {
                  if (!sheetSlot) return
                  setSheet(null)
                  markDayOffFor(sheetSlot)
                }}>
                Выходной на этот день
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => {
                setSheet(null)
                if (sheetSlot) {
                  setPendingInterval({ start: sheetSlot, end: new Date(sheetSlot.getTime() + 60 * 60 * 1000) })
                  setPendingDayOff(false)
                } else {
                  setIntervalMode(true)
                  setIntervalStartMin(null)
                  setIntervalEndMin(null)
                }
              }}>Рабочий интервал</button>
            </>
          )}
          {canPlan && (
            <button type="button" className="btn btn-secondary"
              onClick={() => { setSheet(null); openCreateAt(sheetSlot ?? selectedDate, sheetMasterUserId) }}>
              Создать блок
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => setSheet(null)}>Отмена</button>
        </div>
      </Drawer>

      {visibleBooking && (visibleBooking.manual ? canLogVisit : canBook) && (
        <CalendarBookingDialog
          key={`${salonBookingScope?.branchId ?? 'personal'}:${requestedClient ?? ''}:${visibleBooking.manual ? 'manual' : 'booking'}`}
          token={accessToken} initialStart={visibleBooking.start} timezone={salonTimezone}
          clients={bookingClients} clientsLoading={clients.isLoading} clientsError={clients.error}
          retryClients={() => void clients.refetch()}
          masters={bookingMasters} initialMasterUserId={visibleBooking.masterUserId}
          managed={salonBookingScope} clientCardId={requestedClient} manual={visibleBooking.manual} onClose={closeBooking}
        />
      )}

      {user?.id && (canOpenCalendarArchive || canOpenCalendarPending) && (
        <CalendarWorkAppointmentsPanel
          key={`${routePanel}:${salonBookingScope?.branchId ?? 'personal'}`}
          panel={canOpenCalendarArchive ? 'archive' : 'pending'} userId={user.id}
          personalPending={routePanel === 'pending' && personalPanel}
          salon={salonBookingScope} token={accessToken} onClose={() => setWorkPanel()}
        />
      )}

      <Drawer
        open={schedulePanelOpen && canEditSchedule}
        onClose={closeSchedulePanel}
        title={<div><p className="eyebrow">Календарь</p><h2>Установка графика</h2></div>}
        label="Установка графика"
        panelClassName="schedule-editor-drawer"
      >
        {ownerMode && !focusedMaster ? (
          <p className="muted" data-testid="schedule-editor-need-master">
            Выберите одного мастера через «Вид, фильтры и настройки», чтобы открыть его график.
          </p>
        ) : (
          <ScheduleEditor
            embedded
            tab={scheduleTab}
            initialStart={scheduleStartQ}
            initialEnd={scheduleEndQ}
            targetMasterUserId={focusedMaster?.userId}
            targetOrganizationId={calendarOrgID}
            location={ownerMode ? undefined : {
              timezone: personalTimezone,
              organizationId: personalBranch?.organization_id ?? cabinet.master?.organization_id,
              branchId: cabinet.master?.branch_id,
            }}
            onSaved={() => {
              void qc.invalidateQueries({ queryKey: ['calendar-hours'] })
              void qc.invalidateQueries({ queryKey: ['calendar-exceptions'] })
              void qc.invalidateQueries({ queryKey: ['calendar-work-modes'] })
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
