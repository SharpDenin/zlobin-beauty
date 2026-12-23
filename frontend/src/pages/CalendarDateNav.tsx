import { AppIcon } from '@/shared/ui/AppIcon'
import { zonedYmd, type CalendarViewId } from '@/pages/calendar-helpers'
import { calendarDateFromYmd, formatCalendarPeriod } from '@/pages/calendar-period'

type Props = {
  date: Date
  timezone: string
  view: CalendarViewId
  contextLabel?: string
  onSelectDate: (date: Date) => void
  onShift: (delta: number) => void
}

export function CalendarDateNav({ date, timezone, view, contextLabel, onSelectDate, onShift }: Props) {
  const ymd = zonedYmd(date, timezone)
  const period = formatCalendarPeriod(ymd, view)

  return (
    <div className="cal-date-nav" role="group" aria-label="Навигация по дате">
      <button type="button" className="btn btn-ghost btn-icon" onClick={() => onShift(-1)} aria-label="Назад">
        <AppIcon name="chevronLeft" size={16} />
      </button>
      <label className="cal-period-picker" title={period}>
        <span className="cal-period-label">
          <span aria-live="polite" data-testid="calendar-period">{period}</span>
          {contextLabel && <small className="cal-period-context" aria-hidden>{contextLabel}</small>}
        </span>
        <AppIcon name="chevronDown" size={14} />
        <input
          type="date"
          value={ymd}
          aria-label="Выбрать дату"
          onClick={(event) => {
            try { event.currentTarget.showPicker?.() } catch { /* use the native input */ }
          }}
          onChange={(event) => {
            const value = event.currentTarget.value
            if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
            let next: Date
            try { next = calendarDateFromYmd(value, timezone) } catch { return }
            onSelectDate(next)
          }}
        />
      </label>
      <button type="button" className="btn btn-ghost btn-icon" onClick={() => onShift(1)} aria-label="Вперёд">
        <AppIcon name="chevronRight" size={16} />
      </button>
      <button
        type="button"
        className="btn btn-secondary btn-compact cal-today"
        aria-label="Сегодня"
        title="Сегодня"
        data-testid="calendar-owner-today"
        onClick={() => onSelectDate(new Date())}
      >
        <AppIcon name="calendar" size={16} />
        <span>Сегодня</span>
      </button>
    </div>
  )
}
