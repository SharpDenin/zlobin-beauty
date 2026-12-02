import { useMemo, useState } from 'react'

type Props = {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  suggestions: string[]
  autoFocus?: boolean
  required?: boolean
}

/** Text input with ghost completion: Tab / click accepts the first matching suggestion. */
export function TitleSuggestInput({
  id,
  label,
  value,
  onChange,
  suggestions,
  autoFocus,
  required,
}: Props) {
  const [focused, setFocused] = useState(false)

  const match = useMemo(() => {
    const q = value.trim().toLocaleLowerCase('ru')
    if (!q) return null
    const hit = suggestions.find((s) => {
      const low = s.toLocaleLowerCase('ru')
      return low.startsWith(q) && low !== q
    })
    return hit ?? null
  }, [suggestions, value])

  const suffix = match && value.length > 0 ? match.slice(value.trim().length) : ''

  return (
    <div className="field title-suggest" data-testid={`${id}-suggest`}>
      <label htmlFor={id}>{label}</label>
      <div className="title-suggest-wrap" style={{ position: 'relative' }}>
        <input
          id={id}
          value={value}
          autoFocus={autoFocus}
          aria-required={required}
          autoComplete="off"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.key === 'Tab' || e.key === 'ArrowRight') && match && !e.shiftKey) {
              e.preventDefault()
              onChange(match)
            }
          }}
        />
        {focused && match && (
          <button
            type="button"
            className="btn btn-ghost btn-compact title-suggest-chip"
            data-testid={`${id}-suggestion`}
            tabIndex={-1}
            onMouseDown={(e) => {
              e.preventDefault()
              onChange(match)
            }}
            style={{ marginTop: 6 }}
          >
            {value.trim()}
            <span className="muted">{suffix}</span>
          </button>
        )}
      </div>
      {focused && match && (
        <p className="muted" style={{ margin: '4px 0 0' }}>
          Tab — подставить «{match}»
        </p>
      )}
    </div>
  )
}
