import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type FullCalendar from '@fullcalendar/react'
import { usePreference } from '@/shared/lib/preferences'

export function clampCalendarZoom(value: number) {
  if (!Number.isFinite(value)) return 1
  return Math.round(Math.max(1, Math.min(3, value)) * 100) / 100
}

function distance(first: Touch, second: Touch) {
  return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY)
}

type Pinch = {
  pane: HTMLElement
  grid: HTMLElement | null
  slotHeight: number
  initialDistance: number
  initialZoom: number
  position: number
  center: number
}

// Adjust FullCalendar in place to keep the gesture's original touch targets.
// React commits the final scale and recalculates events on release.
function previewGrid(active: Pinch, zoom: number) {
  if (!active.grid || !active.slotHeight) return false
  const height = Math.round(active.slotHeight * zoom / active.initialZoom)
  active.grid.style.setProperty('--cal-slot-min-height', `${height}px`)
  active.pane.scrollTop = active.position * active.pane.scrollHeight - active.center
  return true
}

/** Adjust slot heights, keeping the time under the fingers in the same place. */
export function useCalendarZoom(
  rootRef: RefObject<HTMLDivElement | null>,
  calendar: RefObject<FullCalendar | null>,
  cancelTap: () => void,
) {
  const [savedZoom, save] = usePreference('calendar.zoom', 1)
  const [preview, setPreview] = useState<number | null>(null)
  const zoom = preview ?? clampCalendarZoom(savedZoom)
  const state = useRef({ zoom, save, cancelTap })
  state.current = { zoom, save, cancelTap }
  const pinch = useRef<Pinch | null>(null)

  useLayoutEffect(() => {
    calendar.current?.getApi().updateSize()
    const active = pinch.current
    if (active) active.pane.scrollTop = active.position * active.pane.scrollHeight - active.center
  }, [zoom, calendar])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let targetZoom = 1
    const capture = { passive: false, capture: true }
    let targets: Element[] = []
    const releaseTargets = () => {
      for (const target of targets) {
        target.removeEventListener('touchmove', move as EventListener, true)
        target.removeEventListener('touchend', end as EventListener, true)
        target.removeEventListener('touchcancel', end as EventListener, true)
      }
      targets = []
    }
    const prevent = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault()
      event.stopPropagation()
    }
    const begin = (event: TouchEvent) => {
      if (pinch.current || event.touches.length !== 2 || document.body.classList.contains('is-cal-resizing')) return
      const first = event.touches[0].target
      const second = event.touches[1].target
      if (!(first instanceof Element) || !(second instanceof Element)) return
      const pane = first.closest<HTMLElement>('.cal-mobile--day .cal-mobile-body, .cal-masters-scroll, .fc-timegrid .fc-scroller-liquid-absolute')
      if (!pane || !pane.contains(second) || !pane.scrollHeight) return
      prevent(event)
      state.current.cancelTap()
      root.dataset.zooming = 'true'
      targetZoom = state.current.zoom
      const center = (event.touches[0].clientY + event.touches[1].clientY) / 2 - pane.getBoundingClientRect().top
      pinch.current = {
        pane, center, position: (pane.scrollTop + center) / pane.scrollHeight,
        grid: pane.closest<HTMLElement>('.calendar-wrap'),
        slotHeight: pane.querySelector('.fc-timegrid-slot-lane')?.getBoundingClientRect().height ?? 0,
        initialDistance: Math.max(distance(event.touches[0], event.touches[1]), 1), initialZoom: targetZoom,
      }
      // Touch events keep their original target even if a grid refresh detaches
      // that cell. In that case the events no longer reach the shell.
      targets = [...new Set([first, second])]
      for (const target of targets) {
        target.addEventListener('touchmove', move as EventListener, capture)
        target.addEventListener('touchend', end as EventListener, capture)
        target.addEventListener('touchcancel', end as EventListener, capture)
      }
    }
    const move = (event: TouchEvent) => {
      const active = pinch.current
      if (!active) return
      prevent(event)
      if (event.touches.length !== 2) return
      targetZoom = clampCalendarZoom(active.initialZoom * distance(event.touches[0], event.touches[1]) / active.initialDistance)
      if (!previewGrid(active, targetZoom)) setPreview(targetZoom)
    }
    const end = (event: TouchEvent) => {
      const active = pinch.current
      if (!active) return
      // Some mobile browsers coalesce the last move with the first touchend.
      const remaining = event.touches[0] ?? event.changedTouches[1]
      if (event.type === 'touchend' && remaining && event.changedTouches[0]) {
        targetZoom = clampCalendarZoom(active.initialZoom * distance(remaining, event.changedTouches[0]) / active.initialDistance)
      }
      if (event.touches.length > 0 && event.type !== 'touchcancel') return
      // FullCalendar also needs the touchend to release its own listeners.
      if (event.cancelable) event.preventDefault()
      delete root.dataset.zooming
      pinch.current = null
      releaseTargets()
      if (event.type === 'touchcancel') targetZoom = active.initialZoom
      previewGrid(active, targetZoom)
      if (event.type !== 'touchcancel') state.current.save(targetZoom)
      setPreview(null)
    }
    root.addEventListener('touchstart', begin, capture)
    root.addEventListener('touchmove', move, capture)
    root.addEventListener('touchend', end, capture)
    root.addEventListener('touchcancel', end, capture)
    return () => {
      releaseTargets()
      root.removeEventListener('touchstart', begin, true)
      root.removeEventListener('touchmove', move, true)
      root.removeEventListener('touchend', end, true)
      root.removeEventListener('touchcancel', end, true)
    }
  }, [rootRef])
  return { zoom, resetZoom: () => save(1) }
}
