import { AppIcon } from '@/shared/ui/AppIcon'
import { zonedYmd, type CalendarViewId } from '@/pages/calendar-helpers'
import { calendarDateFromYmd, formatCalendarPeriod } from '@/pages/calendar-period'

type Props = {
  date: Date
  timezone: string
  view: CalendarViewId
  onSelectDate: (date: Date) => void
  onShift: (delta: number) => void
}

export function CalendarDateNav({ date, timezone, view, onSelectDate, onShift }: Props) {
  const ymd = zonedYmd(date, timezone)
  const period = formatCalendarPeriod(ymd, view)

  return (
    <div className="cal-date-nav" role="group" aria-label="Навигация по дате">
      <button type="button" className="btn btn-ghost btn-icon" onClick={() => onShift(-1)} aria-label="Назад">
        <AppIcon name="chevronLeft" size={16} />
      </button>
      <label className="cal-period-picker">
        <span aria-live="polite" data-testid="calendar-period">{period}</span>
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
        className="btn btn-secondary btn-compact"
        data-testid="calendar-owner-today"
        onClick={() => onSelectDate(new Date())}
      >
        Сегодня
      </button>
    </div>
  )
}
