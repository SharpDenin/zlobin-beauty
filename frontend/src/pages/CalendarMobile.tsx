import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import type { EventInput } from '@fullcalendar/core'
import { EmptyState } from '@/shared/ui/EmptyState'
import { addDaysYmd, formatLocalInTimezone } from '@/shared/lib/time'
import { calendarDateFromYmd } from '@/pages/calendar-period'
import { calendarSlotDate } from '@/pages/calendar-booking'
import {
  buildDayStrip,
  buildHalfHourSlots,
  calendarColorClass,
  canDragAppointment,
  eventOverlapsDay,
  formatCalendarNowLabel,
  LONG_PRESS_MS,
  longPressMoved,
  minutesFromMidnight,
  minutesToHHMM,
  prefersReducedMotion,
  resolveDayWorkWindow,
  weekdayIndex,
  zonedYmd,
} from '@/pages/calendar-helpers'
import {
  attachResizePointerSession,
  findCalendarScrollRoots,
  isShortResizeShell,
  lockCalendarGesture,
  resizeDraftValid,
  type ResizeDraft,
  type ResizeEdge,
} from '@/pages/calendar-event-resize'

type HoursItem = { weekday: number; start_minute: number; end_minute: number }
type ExceptionItem = { id: string; day: string; is_day_off: boolean; start_minute?: number | null; end_minute?: number | null }

type Props = {
  slotPx?: number
  events: EventInput[]
  timezone: string
  selectedDate: Date
  hours: HoursItem[]
  exceptions: ExceptionItem[]
  loading?: boolean
  moving?: boolean
  monthMode?: boolean
  showDayStrip?: boolean
  intervalSelecting?: boolean
  intervalStartMin?: number | null
  intervalEndMin?: number | null
  onSelectDate: (date: Date) => void
  onEventClick: (id: string) => void
  onEventLongPress?: (id: string) => void
  onCreateSlot?: (start: Date) => void
  onCreateEvent?: (start: Date) => void
  onLongPressEmpty?: (start: Date) => void
  onIntervalSlotTap?: (slotMin: number) => void
  onSaveInterval?: () => void
  onCancelInterval?: () => void
  onEventResize?: (id: string, startMin: number, endMin: number) => void | Promise<void>
  canResizeEvent?: (event: EventInput) => boolean
}

function padTime(minutes: number) {
  return minutesToHHMM(minutes)
}

function defaultCanResize(e: EventInput) {
  const p = e.extendedProps as { readonly?: boolean; kind?: string; status?: string; bookingMode?: string } | undefined
  if (p?.readonly) return false
  if (e.display === 'background' || p?.kind === 'work-mode') return false
  if (p?.kind === 'appointment') {
    return canDragAppointment(String(p.status ?? ''), String(p.bookingMode ?? ''))
  }
  return true
}

export function CalendarMobile({
  slotPx = 56,
  events,
  timezone,
  selectedDate,
  hours,
  exceptions,
  loading,
  moving,
  monthMode,
  showDayStrip,
  intervalSelecting,
  intervalStartMin,
  intervalEndMin,
  onSelectDate,
  onEventClick,
  onEventLongPress,
  onCreateSlot,
  onCreateEvent,
  onLongPressEmpty,
  onIntervalSlotTap,
  onSaveInterval,
  onCancelInterval,
  onEventResize,
  canResizeEvent,
}: Props) {
  const stripRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLElement | null>(null)
  const longPressTimer = useRef<number | null>(null)
  const longPressFired = useRef(false)
  const resizeJustFinished = useRef(false)
  const pressOrigin = useRef<{ x: number; y: number } | null>(null)
  const resizeBase = useRef<{ id: string; edge: ResizeEdge; startMin: number; endMin: number } | null>(null)
  const resizeCleanup = useRef<(() => void) | null>(null)
  const gestureUnlock = useRef<(() => void) | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const scrolledOnce = useRef(false)
  const [resizeDraft, setResizeDraft] = useState<ResizeDraft | null>(null)
  // Label = device clock (+ scale hint when zones differ). Position = service TZ.
  const [nowLabel, setNowLabel] = useState(() => formatCalendarNowLabel(new Date(), timezone))
  const ymd = zonedYmd(selectedDate, timezone)
  const todayYmd = zonedYmd(new Date(), timezone)
  const strip = useMemo(() => showDayStrip ? buildDayStrip(selectedDate, timezone, 14) : [], [showDayStrip, selectedDate, timezone])
  const dayEventWindows = useMemo(() => events.flatMap((event) => {
    if (!event.start || event.display === 'background' || event.extendedProps?.kind === 'work-mode') return []
    const start = new Date(String(event.start))
    const end = event.end ? new Date(String(event.end)) : new Date(start.getTime() + 30 * 60_000)
    if (!(end.getTime() > start.getTime())) return []
    const startDay = zonedYmd(start, timezone)
    const endDay = zonedYmd(end, timezone)
    if (startDay > ymd || endDay < ymd) return []
    const startMin = startDay === ymd ? minutesFromMidnight(start, timezone) : 0
    const endMin = endDay === ymd ? minutesFromMidnight(end, timezone) : 24 * 60
    if (endMin <= startMin) return []
    return [{ event, startMin, endMin, canResize: startDay === ymd && endDay === ymd }]
  }).sort((a, b) => a.startMin - b.startMin), [events, timezone, ymd])
  const work = useMemo(
    () => resolveDayWorkWindow(ymd, weekdayIndex(selectedDate, timezone), hours, exceptions),
    [ymd, selectedDate, timezone, hours, exceptions],
  )
  const isToday = ymd === todayYmd
  // Marker position follows the service-location timeline so it aligns with slots.
  const nowMin = isToday ? minutesFromMidnight(new Date(), timezone) : -1
  const dayContextLabel = new Intl.DateTimeFormat('ru-RU', {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(selectedDate)

  const slots = useMemo(() => {
    const working = work.status === 'open' ? buildHalfHourSlots(work.startMin, work.endMin) : []
    if (intervalSelecting) return working
    // Keep booked events visible even outside working hours, without adding free slots there.
    const booked = dayEventWindows.map(({ startMin }) => Math.floor(startMin / 30) * 30)
    return [...new Set([...working, ...booked])].sort((a, b) => a - b)
  }, [work, dayEventWindows, intervalSelecting])

  useEffect(() => {
    scrolledOnce.current = false
  }, [ymd])

  useEffect(() => {
    const selected = stripRef.current?.querySelector('[aria-current="date"]')
    selected?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
  }, [ymd, showDayStrip])

  useEffect(() => {
    if (!isToday) return
    const tick = () => setNowLabel(formatCalendarNowLabel(new Date(), timezone))
    tick()
    const id = window.setInterval(tick, 60_000)
    return () => window.clearInterval(id)
  }, [isToday, timezone])

  useEffect(() => {
    return () => {
      resizeCleanup.current?.()
      resizeCleanup.current = null
      gestureUnlock.current?.()
      gestureUnlock.current = null
    }
  }, [])

  useEffect(() => {
    if (loading || monthMode || scrolledOnce.current || slots.length === 0) return
    const frame = requestAnimationFrame(() => {
      const pane = listRef.current?.closest<HTMLElement>('.cal-mobile-body')
      const target =
        listRef.current?.querySelector('.cal-now-marker') ??
        listRef.current?.querySelector('.cal-slot-event') ??
        listRef.current?.querySelector('.cal-slot-row.is-free') ??
        null
      if (!pane || !target) return
      scrolledOnce.current = true
      // Move only the timeline. Scrolling ancestors would also shift the toolbar during a tap.
      pane.scrollTop = Math.max(0, pane.scrollTop + target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 96)
    })
    return () => cancelAnimationFrame(frame)
  }, [loading, monthMode, ymd, slots.length])

  function clearLongPress() {
    if (longPressTimer.current != null) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
    pressOrigin.current = null
  }

  function armLongPress(onFire: () => void) {
    if (longPressTimer.current != null) window.clearTimeout(longPressTimer.current)
    longPressFired.current = false
    longPressTimer.current = window.setTimeout(() => {
      if (rootRef.current?.closest('[data-zooming]')) return
      longPressFired.current = true
      navigator.vibrate?.(10)
      onFire()
      longPressTimer.current = null
    }, LONG_PRESS_MS)
  }

  function suppressClickIfLongPress(e: { preventDefault: () => void; stopPropagation: () => void }) {
    if (resizeJustFinished.current) {
      e.preventDefault()
      e.stopPropagation()
      resizeJustFinished.current = false
      return true
    }
    if (!longPressFired.current) return false
    e.preventDefault()
    e.stopPropagation()
    longPressFired.current = false
    return true
  }

  function beginCalResize() {
    gestureUnlock.current?.()
    gestureUnlock.current = lockCalendarGesture(findCalendarScrollRoots(rootRef.current))
    document.body.dataset.calGestureLockSource = 'custom-resize-pointerdown'
  }

  function endCalResize() {
    resizeCleanup.current?.()
    resizeCleanup.current = null
    gestureUnlock.current?.()
    gestureUnlock.current = null
    delete document.body.dataset.calGestureLockSource
    resizeBase.current = null
    setResizeDraft(null)
  }

  function onResizeHandleDown(
    e: ReactPointerEvent<HTMLSpanElement>,
    edge: ResizeEdge,
    eid: string,
    startMin: number,
    endMin: number,
  ) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    clearLongPress()
    resizeCleanup.current?.()
    resizeBase.current = { id: eid, edge, startMin, endMin }
    setResizeDraft({ id: eid, edge, startMin, endMin })
    beginCalResize()
    const captureEl = e.currentTarget
    try {
      captureEl.setPointerCapture(e.pointerId)
    } catch {
      /* some WebViews reject capture; window listeners still drive the gesture */
    }
    resizeCleanup.current = attachResizePointerSession(
      {
        pointerId: e.pointerId,
        edge,
        id: eid,
        startMin,
        endMin,
        originY: e.clientY,
        slotPx,
        captureTarget: captureEl,
      },
      {
        onMove: (next) => setResizeDraft({ id: eid, edge, ...next }),
        onEnd: (next) => {
          const base = resizeBase.current
          const draft: ResizeDraft = { id: eid, edge, ...next }
          endCalResize()
          if (!base || !resizeDraftValid(draft)) return
          const changed = draft.startMin !== base.startMin || draft.endMin !== base.endMin
          if (changed && onEventResize) {
            resizeJustFinished.current = true
            void onEventResize(draft.id, draft.startMin, draft.endMin)
          }
        },
        onCancel: () => {
          endCalResize()
        },
      },
    )
  }

  function onPressMove(e: ReactPointerEvent) {
    const origin = pressOrigin.current
    if (!origin || longPressTimer.current == null) return
    if (longPressMoved(e.clientX - origin.x, e.clientY - origin.y)) {
      clearLongPress()
    }
  }

  const monthCells = useMemo(() => {
    if (!monthMode) return []
    const first = `${ymd.slice(0, 7)}-01`
    const anchor = calendarDateFromYmd(first, timezone)
    const startPad = weekdayIndex(anchor, timezone)
    const pad = (startPad + 6) % 7
    const [year, month] = first.split('-').map(Number)
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const cells: Array<{ date: Date; ymd: string; day: number; count: number }> = []
    for (let i = 0; i < pad; i++) {
      cells.push({ date: new Date(0), ymd: `pad-${i}`, day: 0, count: 0 })
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const cellYmd = addDaysYmd(first, day - 1)
      const d = calendarDateFromYmd(cellYmd, timezone)
      const count = events.filter(
        (e) => e.start && e.display !== 'background' && eventOverlapsDay(String(e.start), e.end ? String(e.end) : undefined, cellYmd, timezone),
      ).length
      cells.push({ date: d, ymd: cellYmd, day, count })
    }
    return cells
  }, [monthMode, ymd, timezone, events])

  if (monthMode) {
    return (
      <div className="cal-mobile cal-mobile--month" data-testid="calendar-mobile">
        <div className="cal-month-dots" role="grid" aria-label="Месяц">
          {['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map((d) => (
            <span key={d} className="muted" style={{ textAlign: 'center', fontSize: 11 }}>{d}</span>
          ))}
          {monthCells.map((c) =>
            c.day === 0 ? (
              <span key={c.ymd} />
            ) : (
              <button
                key={c.ymd}
                type="button"
                className={`cal-month-cell ${c.ymd === todayYmd ? 'is-today' : ''} ${c.ymd === ymd ? 'is-selected' : ''}`}
                onPointerDown={(e) => {
                  if (e.pointerType === 'mouse' && e.button !== 0) return
                  pressOrigin.current = { x: e.clientX, y: e.clientY }
                  armLongPress(() => {
                    const start = calendarSlotDate(c.ymd, hours.find((h) => h.weekday === weekdayIndex(c.date, timezone))?.start_minute ?? 10 * 60, timezone)
                    if (start) onLongPressEmpty?.(start)
                  })
                }}
                onPointerMove={onPressMove}
                onPointerUp={() => clearLongPress()}
                onPointerCancel={() => clearLongPress()}
                onClick={(e) => {
                  if (suppressClickIfLongPress(e)) return
                  onSelectDate(c.date)
                  if (c.count > 0) {
                    const cellEvents = events.filter(
                      (ev) =>
                        ev.id
                        && ev.start
                        && ev.display !== 'background'
                        && eventOverlapsDay(String(ev.start), ev.end ? String(ev.end) : undefined, c.ymd, timezone),
                    )
                    if (cellEvents.length === 1 && cellEvents[0].id && onEventLongPress) {
                      onEventLongPress(String(cellEvents[0].id))
                    }
                  }
                }}
              >
                <span>{c.day}</span>
                <span className="cal-month-dots-row" aria-hidden>
                  {Array.from({ length: Math.min(3, c.count) }, (_, i) => (
                    <span key={i} className="cal-month-dot" />
                  ))}
                </span>
              </button>
            ),
          )}
        </div>
      </div>
    )
  }

  const freeSlotLabel = intervalSelecting
    ? undefined
    : `Свободное время · ${dayContextLabel}`

  return (
    <div
      ref={rootRef}
      className={`cal-mobile cal-mobile--day${resizeDraft ? ' is-cal-resizing' : ''}`}
      data-testid="calendar-mobile"
      data-day-list="true"
      style={{ '--cal-slot-row-h': `${slotPx}px` } as CSSProperties}
    >
      {showDayStrip && <div className="cal-mobile-chrome">
        <div className="cal-day-strip" ref={stripRef} role="listbox" aria-label="Дни">
          {strip.map((d) => {
            const selected = d.ymd === ymd
            return (
              <button
                key={d.ymd}
                type="button"
                role="option"
                aria-selected={selected}
                aria-current={selected ? 'date' : undefined}
                aria-label={`${d.weekday} ${d.day}${d.isToday ? ', сегодня' : ''}`}
                className={`cal-day-chip ${selected ? 'is-selected' : ''} ${d.isToday ? 'is-today' : ''}`}
                onClick={() => onSelectDate(d.date)}
              >
                <span className="cal-day-chip-wd">{d.weekday}</span>
                <span className="cal-day-chip-num">{d.day}</span>
              </button>
            )
          })}
        </div>
      </div>}

      <div className="cal-mobile-body">
      {intervalSelecting ? (
        <div className="cal-interval-bar" role="status">
          <span>
            {intervalStartMin == null
              ? 'Выберите начало интервала'
              : intervalEndMin == null
                ? `Начало ${padTime(intervalStartMin)} — выберите конец`
                : `${padTime(Math.min(intervalStartMin, intervalEndMin))}–${padTime(Math.max(intervalStartMin, intervalEndMin) + 30)}`}
          </span>
          <div className="row gap">
            {intervalStartMin != null && intervalEndMin != null ? (
              <button type="button" className="btn btn-primary btn-compact" onClick={onSaveInterval}>Сохранить рабочий интервал</button>
            ) : null}
            <button type="button" className="btn btn-ghost btn-compact" onClick={onCancelInterval}>Отмена</button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className="cal-slot-grid" aria-busy="true">
          <div className="skeleton skeleton-card" />
          <div className="skeleton skeleton-card" />
          <div className="skeleton skeleton-card" />
        </div>
      ) : work.status === 'unset' && dayEventWindows.length === 0 ? (
        <EmptyState
          title="Рабочий график пока не задан"
          text="Календарь покажет рабочие часы после того, как мастер сохранит расписание."
        />
      ) : work.status === 'day_off' && dayEventWindows.length === 0 ? (
        <EmptyState
          title="Выходной"
          text="В этот день график закрыт. Можно открыть другой день или добавить личное событие."
          action={
            onCreateEvent ? (
              <button type="button" className="btn" onClick={() => onCreateEvent(selectedDate)}>
                Добавить событие
              </button>
            ) : undefined
          }
        />
      ) : (
        <ol className="cal-slot-grid" ref={(el) => { listRef.current = el }} aria-label={`Слоты на ${dayContextLabel}`}>
          {work.status === 'day_off' ? (
            <li className="cal-hours-hint muted" role="status">Выходной по графику — показаны существующие события</li>
          ) : work.status === 'unset' ? (
            <li className="cal-hours-hint muted" role="status">Рабочий график не задан — показаны существующие события</li>
          ) : null}
          {slots.flatMap((slotMin) => {
            const rows: ReactElement[] = []
            const showNow =
              isToday &&
              work.status === 'open' &&
              nowMin >= slotMin &&
              nowMin < slotMin + 30 &&
              nowMin >= work.startMin &&
              nowMin < work.endMin

            if (showNow) {
              rows.push(
                <li
                  key={`now-${slotMin}`}
                  className="cal-now-marker"
                  aria-current="time"
                  data-testid="calendar-now-marker"
                  style={{ scrollMarginTop: 96 }}
                >
                  <span className="cal-now-marker-line" aria-hidden />
                  <span className="cal-now-marker-label">{nowLabel}</span>
                </li>,
              )
            }

            const inInterval =
              intervalSelecting &&
              intervalStartMin != null &&
              (intervalEndMin == null
                ? slotMin === intervalStartMin
                : slotMin >= Math.min(intervalStartMin, intervalEndMin) &&
                  slotMin <= Math.max(intervalStartMin, intervalEndMin))

            const covering = dayEventWindows.filter(({ startMin, endMin }) => startMin < slotMin + 30 && endMin > slotMin)
            const startingHere = covering.filter(({ startMin }) => Math.floor(startMin / 30) * 30 === slotMin)

            if (startingHere.length > 0 && !intervalSelecting) {
              for (const { event: e, startMin, endMin, canResize } of startingHere) {
                const start = String(e.start)
                const end = e.end ? String(e.end) : start
                const eid = String(e.id)
                const isResizing = resizeDraft?.id === eid
                const liveStart = isResizing ? resizeDraft!.startMin : startMin
                const liveEnd = isResizing ? resizeDraft!.endMin : endMin
                const span = Math.max(1, Math.ceil((liveEnd - liveStart) / 30))
                const showResizeHandles = canResize && (canResizeEvent?.(e) ?? defaultCanResize(e))
                const classes = Array.isArray(e.classNames) ? e.classNames.join(' ') : String(e.classNames ?? '')
                const colorClass = calendarColorClass(String(e.extendedProps?.color ?? ''), String(e.extendedProps?.category ?? 'task'))
                const client = String(e.extendedProps?.clientName ?? '')
                const status = String(e.extendedProps?.statusLabel ?? '')
                const timeLabel = isResizing
                  ? `${minutesToHHMM(liveStart)}–${minutesToHHMM(liveEnd)}`
                  : (() => {
                      const eventTz = String((e.extendedProps as { timezone?: string } | undefined)?.timezone || timezone)
                      return `${formatLocalInTimezone(start, eventTz)}–${formatLocalInTimezone(end, eventTz)}`
                    })()
                const accentStyle =
                  colorClass === 'cal-color-hex'
                    ? ({
                        ['--cal-event-accent' as string]: String(e.extendedProps?.colorCss ?? e.extendedProps?.color),
                        ['--cal-event-span' as string]: String(span),
                      } as CSSProperties)
                    : ({ ['--cal-event-span' as string]: String(span) } as CSSProperties)
                rows.push(
                  <li
                    key={String(e.id)}
                    className="cal-slot-row is-busy is-event-span"
                    data-testid="calendar-event-span"
                    data-span={span}
                    style={accentStyle}
                  >
                    <time className="cal-slot-time is-busy" dateTime={start}>
                      {padTime(isResizing ? liveStart : slotMin)}
                    </time>
                    <div
                      className={`cal-slot-event-shell${isResizing ? ' is-resizing' : ''}${
                        isShortResizeShell(Math.max(slotPx / 2, span * slotPx - 8)) ? ' is-short' : ''
                      }`}
                    >
                      {showResizeHandles ? (
                        <span
                          className="cal-resize-handle is-start"
                          role="separator"
                          aria-label="Растянуть начало события"
                          onPointerDown={(ev) => onResizeHandleDown(ev, 'start', eid, startMin, endMin)}
                        />
                      ) : null}
                      <button
                        type="button"
                        className={`cal-slot-event ${classes} ${colorClass}${isResizing ? ' is-resizing' : ''}`}
                        style={accentStyle}
                        onClick={(ev) => {
                          if (suppressClickIfLongPress(ev)) return
                          if (resizeDraft) return
                          if (e.id) onEventClick(String(e.id))
                        }}
                        onPointerDown={(ev) => {
                          if (resizeDraft) return
                          pressOrigin.current = { x: ev.clientX, y: ev.clientY }
                          if (e.id && onEventLongPress) {
                            armLongPress(() => onEventLongPress(String(e.id)))
                          }
                        }}
                        onPointerMove={onPressMove}
                        onPointerUp={clearLongPress}
                        onPointerCancel={clearLongPress}
                        onPointerLeave={clearLongPress}
                        disabled={moving}
                      >
                        <strong>{e.title}</strong>
                        <span className="muted">
                          {timeLabel}
                          {client ? ` · ${client}` : ''}
                          {status ? ` · ${status}` : ''}
                        </span>
                      </button>
                      {showResizeHandles ? (
                        <span
                          className="cal-resize-handle is-end"
                          role="separator"
                          aria-label="Растянуть окончание события"
                          onPointerDown={(ev) => onResizeHandleDown(ev, 'end', eid, startMin, endMin)}
                        />
                      ) : null}
                    </div>
                  </li>,
                )
              }
              return rows
            }

            // Continuation of a multi-slot event: height already claimed by the start row.
            if (covering.length > 0 && !intervalSelecting) {
              return rows
            }

            const openSlot = () => {
              if (intervalSelecting) {
                onIntervalSlotTap?.(slotMin)
                return
              }
              const start = calendarSlotDate(ymd, slotMin, timezone)
              if (start) onCreateSlot?.(start)
            }
            const holdSlot = () => {
              const start = calendarSlotDate(ymd, slotMin, timezone)
              if (start) onLongPressEmpty?.(start)
            }

            rows.push(
              <li key={slotMin} className={`cal-slot-row is-free ${inInterval ? 'is-interval' : ''}`}>
                <button
                  type="button"
                  className={`cal-slot-time is-free ${inInterval ? 'is-interval' : ''}`}
                  disabled={!intervalSelecting && !onCreateSlot && !onLongPressEmpty}
                  onClick={(ev) => {
                    if (suppressClickIfLongPress(ev)) return
                    openSlot()
                  }}
                  onPointerDown={(ev) => {
                    pressOrigin.current = { x: ev.clientX, y: ev.clientY }
                    if (!intervalSelecting) {
                      armLongPress(holdSlot)
                    }
                  }}
                  onPointerMove={onPressMove}
                  onPointerUp={clearLongPress}
                  onPointerCancel={clearLongPress}
                  onPointerLeave={clearLongPress}
                >
                  {padTime(slotMin)}
                </button>
                <button
                  type="button"
                  className={`cal-slot-body is-free ${inInterval ? 'is-interval' : ''}`}
                  disabled={!intervalSelecting && !onCreateSlot && !onLongPressEmpty}
                  onClick={(ev) => {
                    if (suppressClickIfLongPress(ev)) return
                    openSlot()
                  }}
                  onPointerDown={(ev) => {
                    pressOrigin.current = { x: ev.clientX, y: ev.clientY }
                    if (!intervalSelecting) {
                      armLongPress(holdSlot)
                    }
                  }}
                  onPointerMove={onPressMove}
                  onPointerUp={clearLongPress}
                  onPointerCancel={clearLongPress}
                  onPointerLeave={clearLongPress}
                >
                  <span className="cal-slot-free-label">
                    {intervalSelecting
                      ? (inInterval ? 'В выбранном интервале' : 'Свободное время')
                      : ymd < todayYmd || (isToday && slotMin <= nowMin)
                        ? `Прошедшее время · ${dayContextLabel}`
                        : freeSlotLabel}
                  </span>
                  <span className="chev" aria-hidden>›</span>
                </button>
              </li>,
            )
            return rows
          })}
        </ol>
      )}
      </div>
    </div>
  )
}
