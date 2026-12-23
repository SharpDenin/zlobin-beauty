import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { formatDualTime, formatLocalInTimezone, formatRangeInTimezone } from '@/shared/lib/time'
import { appointmentStatusLabel } from '@/shared/lib/status'
import { BrandLogo } from '@/shared/ui/BrandLogo'

type Interval = { starts_at: string; ends_at: string }
type Session = Interval & { id: string; title?: string; timezone: string; remaining: number; status: string }

type Props = {
  stage: 'time' | 'review' | 'result'
  service: { name: string; duration_minutes: number; price_minor: number; currency?: string }
  master: string
  city?: string
  address?: string
  branch?: string
  locationHint?: string
  fixed: boolean
  date: string
  dates: string[]
  earliestDate: string
  timezone: string
  selectionId: string
  selection?: Interval | null
  slots: Interval[]
  busy: Interval[]
  sessions: Session[]
  loading: boolean
  availabilityError?: string
  submissionError?: string | null
  forOther: boolean
  note: string
  saving: boolean
  result?: { id: string; status?: string } | null
  resultMessage?: string | null
  onBack: () => void
  onDate: (date: string) => void
  onSelect: (id: string) => void
  onReview: () => void
  onForOther: (value: boolean) => void
  onNote: (value: string) => void
  onSubmit: () => void
  alternate?: ReactNode
}

function civilDate(value: string) {
  return new Date(`${value}T12:00:00`)
}

export function MobileBooking(props: Props) {
  const { stage, service, fixed, result, selection, timezone } = props
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    window.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
  }, [stage])

  const cost = new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: service.currency || 'RUB',
    minimumFractionDigits: service.price_minor % 100 ? 2 : 0,
  }).format(service.price_minor / 100)
  const displayDate = selection ? formatDualTime(selection.starts_at, timezone, { withDate: true }) : ''
  const range = selection ? formatRangeInTimezone(selection.starts_at, selection.ends_at, timezone) : ''
  const title = stage === 'result' ? 'Статус записи' : stage === 'review' ? 'Проверка записи' : 'Выбор времени'
  const location = [props.branch, props.city, props.address].filter(Boolean).join(' · ')

  return (
    <main id="mp-booking" className="saloni-mobile-screen" aria-labelledby="saloni-booking-title">
      <header className="saloni-mobile-bar">
        {stage !== 'result' ? (
          <button type="button" className="saloni-control" onClick={props.onBack} disabled={props.saving}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
              <path d="m14 6-6 6 6 6" />
            </svg>
            Назад
          </button>
        ) : <Link className="saloni-control" to="/my-appointments">Мои записи</Link>}
        {stage !== 'result' && <span>{stage === 'time' ? 'Шаг 1 из 2' : 'Шаг 2 из 2'}</span>}
        <Link to="/" className="home-logo" aria-label="На главную"><BrandLogo size="sm" /></Link>
      </header>
      <div className="saloni-mobile-body">
        <h1 id="saloni-booking-title" ref={heading} tabIndex={-1}>{title}</h1>
        {stage === 'result' && (
          <section className="saloni-summary" role="status">
            <h2>{result?.status === 'pending_confirmation' ? 'Ожидает подтверждения мастера'
              : result?.status ? appointmentStatusLabel(result.status) : props.resultMessage || 'Статус уточняется'}</h2>
          </section>
        )}
        <section className="saloni-summary" aria-label="Детали записи">
          <div><h2>{service.name}</h2>{stage === 'time' && <strong>{cost}</strong>}</div>
          <p className="saloni-meta">{props.master} · {service.duration_minutes} мин</p>
          <p className="saloni-meta">{props.locationHint || location || 'Адрес не указан'}</p>
          {stage !== 'time' && (
            <>
              <hr />
              <div>
                <span className="saloni-stack">
                  <strong>Дата и время</strong>
                  <span>{range || displayDate}</span>
                </span>
                {stage === 'review' && (
                  <button type="button" className="saloni-control" aria-label="Изменить дату и время" onClick={props.onBack} disabled={props.saving}>Изменить</button>
                )}
              </div>
              <hr />
              <div><span>Итоговая стоимость</span><strong>{cost}</strong></div>
            </>
          )}
        </section>

        {stage === 'time' && (
          <>
            {!fixed && (
              <section className="saloni-stack" aria-labelledby="saloni-booking-date">
                <h2 id="saloni-booking-date">Дата</h2>
                <div className="saloni-date-row" role="group" aria-labelledby="saloni-booking-date">
                  {props.dates.map((date) => (
                    <button key={date} type="button" className="saloni-control saloni-control--outline" data-testid="mp-date"
                      aria-pressed={props.date === date}
                      aria-label={civilDate(date).toLocaleDateString('ru-RU', { weekday: 'long', month: 'long', day: 'numeric' })}
                      onClick={() => props.onDate(date)}>
                      <span>{civilDate(date).toLocaleDateString('ru-RU', { weekday: 'short' })}</span>
                      <strong>{civilDate(date).getDate()}</strong>
                    </button>
                  ))}
                </div>
                <label htmlFor="saloni-date" className="saloni-meta">Или выберите дату</label>
                <input className="saloni-input" id="saloni-date" type="date" min={props.earliestDate} value={props.date}
                  onChange={(e) => { if (e.target.value && e.target.validity.valid) props.onDate(e.target.value) }} />
              </section>
            )}
            <section className="saloni-stack" aria-labelledby="saloni-booking-time" aria-busy={props.loading}>
              <h2 id="saloni-booking-time">{fixed ? 'Доступные сеансы' : 'Свободное время'}</h2>
              {props.loading ? <p role="status">Загружаем расписание…</p>
                : props.availabilityError ? <p className="saloni-alert" role="alert">{props.availabilityError}</p>
                : fixed ? (
                  <>
                    {!props.sessions.some((session) => session.status === 'scheduled' && session.remaining > 0) && <p>Нет доступных сеансов</p>}
                    {props.sessions.filter((session) => session.status !== 'cancelled').map((session) => (
                      <button key={session.id} type="button" className="saloni-control saloni-control--outline" data-testid="mp-occurrence"
                        disabled={session.status !== 'scheduled' || session.remaining <= 0} aria-pressed={props.selectionId === session.id}
                        onClick={() => props.onSelect(session.id)}>
                        <span className="saloni-stack">
                          <strong>{session.title || 'Сеанс'}</strong>
                          <span>{formatRangeInTimezone(session.starts_at, session.ends_at, session.timezone)}</span>
                          <span>Мест: {session.remaining}</span>
                        </span>
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    {props.slots.length ? (
                      <div className="saloni-grid" data-testid="mp-slot-grid">
                        {props.slots.map((slot) => (
                          <button key={slot.starts_at} type="button" className="saloni-control saloni-control--outline" data-testid="mp-slot"
                            aria-pressed={props.selectionId === slot.starts_at} onClick={() => props.onSelect(slot.starts_at)}>
                            {formatLocalInTimezone(slot.starts_at, timezone)}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="saloni-stack" data-testid="mp-slots-empty">
                        <p role="status">На эту дату нет свободных окон.</p>
                        <button className="saloni-control" data-testid="mp-slots-pick-date" type="button"
                          onClick={() => document.getElementById('saloni-date')?.focus()}>Выбрать другую дату</button>
                      </div>
                    )}
                    {props.busy.length > 0 && (
                      <div className="saloni-stack" data-testid="mp-day-busy">
                        <h2>Занятые интервалы</h2>
                        {props.busy.map((item) => <p key={item.starts_at} className="saloni-meta" data-testid="mp-busy-block">{formatLocalInTimezone(item.starts_at, timezone)}–{formatLocalInTimezone(item.ends_at, timezone)} · Занято</p>)}
                      </div>
                    )}
                  </>
                )}
            </section>
            {props.alternate}
          </>
        )}

        {stage === 'review' && (
          <>
            <label className="saloni-check" data-testid="booked-for-other">
              <input type="checkbox" checked={props.forOther} disabled={props.saving} onChange={(event) => props.onForOther(event.target.checked)} />
              Записываю не себя
            </label>
            {props.forOther && (
              <div className="saloni-stack">
                <label htmlFor="saloni-booked-for-note">Кого записываете *</label>
                <input className="saloni-input" id="saloni-booked-for-note" data-testid="booked-for-note"
                  required value={props.note} disabled={props.saving} onChange={(event) => props.onNote(event.target.value)} />
              </div>
            )}
          </>
        )}
        {props.submissionError && stage !== 'result' && <p className="saloni-alert" role="alert">{props.submissionError}</p>}
      </div>
      <footer className="saloni-actions">
        {stage === 'time' ? (
          <>
            <p className="saloni-meta" aria-live="polite">{selection ? `Выбрано: ${displayDate}` : 'Выберите свободное время'}</p>
            <button type="button" className="saloni-control saloni-control--primary" disabled={!selection} onClick={props.onReview}>Проверить запись</button>
          </>
        ) : stage === 'review' ? (
          <>
            <p className="saloni-meta">Время подтвердит мастер. При включённом автоподтверждении запись подтвердится сразу.</p>
            <button type="button" className="saloni-control saloni-control--primary"
              disabled={props.saving || !selection || (props.forOther && !props.note.trim())} onClick={props.onSubmit}>
              {props.saving ? 'Отправляем…' : 'Отправить заявку'}
            </button>
          </>
        ) : (
          <Link className="saloni-control saloni-control--primary" to={result?.id ? `/appointments/${result.id}` : '/my-appointments'}>
            {result?.id ? 'Открыть запись' : 'К моим записям'}
          </Link>
        )}
      </footer>
    </main>
  )
}
