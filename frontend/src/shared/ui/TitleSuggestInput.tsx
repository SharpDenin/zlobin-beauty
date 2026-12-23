import { useState } from 'react'

type Props = {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  suggestions: string[]
  autoFocus?: boolean
  required?: boolean
}

/** Show recent titles explicitly, or filter them as the user types. */
export function TitleSuggestInput({
  id,
  label,
  value,
  onChange,
  suggestions,
  autoFocus,
  required,
}: Props) {
  const [mode, setMode] = useState<'all' | 'matching' | null>(null)
  const query = value.trim().toLocaleLowerCase('ru')
  const matches = mode === 'all' ? suggestions : suggestions.filter(title => title.toLocaleLowerCase('ru').includes(query))
  const prefix = query && matches.find(title => title.toLocaleLowerCase('ru').startsWith(query) && title.length > query.length)
  function apply(title: string) {
    onChange(title)
    setMode(null)
  }

  return (
    <div className="field title-suggest" data-testid={`${id}-suggest`} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setMode(null)
    }}>
      <label htmlFor={id}>{label}</label>
      <div className="calendar-search-line">
        <input
          id={id}
          value={value}
          autoFocus={autoFocus}
          aria-required={required}
          autoComplete="off"
          placeholder="Название события"
          onChange={(e) => {
            onChange(e.target.value)
            setMode('matching')
          }}
          onKeyDown={(e) => {
            if (mode === 'matching' && (e.key === 'Tab' || e.key === 'ArrowRight') && prefix && !e.shiftKey) {
              e.preventDefault()
              apply(prefix)
            }
          }}
        />
        <button type="button" className="btn btn-secondary btn-compact" aria-expanded={mode !== null && matches.length > 0}
          aria-label="Недавние названия" onMouseDown={event => event.preventDefault()}
          onClick={() => setMode(mode === 'all' ? null : 'all')}>Недавние</button>
      </div>
      {mode && matches.length > 0 && (
        <div className="calendar-choice-list" role="group" aria-label="Подсказки">
          {matches.map(title => (
            <button type="button" key={title} className="btn btn-ghost" onMouseDown={event => event.preventDefault()}
              onClick={() => apply(title)}>{title}</button>
          ))}
        </div>
      )}
    </div>
  )
}
