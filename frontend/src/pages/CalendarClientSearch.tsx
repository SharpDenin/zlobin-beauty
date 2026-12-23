import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/AuthProvider'
import { apiRequest } from '@/shared/api/client'
import { type BookingClient, bookingClientResults, type DirectoryHit } from '@/pages/calendar-booking'

type Props = {
  clients: BookingClient[]
  selected?: BookingClient
  masterId?: string
  loading: boolean
  disabled: boolean
  manual: boolean
  onSelect: (client: BookingClient | null) => void
}

export function CalendarClientSearch({ clients, selected, masterId, loading, disabled, manual, onSelect }: Props) {
  const { accessToken, user } = useAuth()
  const inputRef = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [debounced, setDebounced] = useState('')
  const query = text.trim()
  const search = open && !selected && query.length >= 2
  useEffect(() => {
    if (!search) return
    const timer = window.setTimeout(() => setDebounced(query), 300)
    return () => window.clearTimeout(timer)
  }, [query, search])

  // Only request the public projection on an explicit search. Never load
  // private cards for directory hits or reuse the previous query's results.
  const directory = useQuery({
    queryKey: ['calendar-client-search', user?.id, query],
    queryFn: ({ signal }) => apiRequest<{ items: DirectoryHit[] }>(
      `/v1/contacts/search?q=${encodeURIComponent(query)}&clients_only=true`, { token: accessToken, signal },
    ),
    enabled: Boolean(accessToken && search && debounced === query),
    retry: false,
    gcTime: 0,
  })
  const waiting = search && (debounced !== query || directory.isFetching)
  const results = bookingClientResults(clients, search ? directory.data?.items ?? [] : [], query, masterId)

  return (
    <div className="field calendar-search" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
      <label htmlFor="calendar-booking-client">Клиент *</label>
      <div className="calendar-search-line">
        <input ref={inputRef} id="calendar-booking-client" data-testid={manual ? 'manual-client' : undefined}
          type="search" autoComplete="off" disabled={disabled} required
          placeholder="Имя, телефон или почта" value={selected?.display_name ?? text}
          onFocus={event => {
            if (selected) event.currentTarget.select()
            setOpen(true)
          }}
          onChange={event => {
            onSelect(null)
            setText(event.target.value)
            setOpen(true)
          }} />
        {selected && <button type="button" className="btn btn-ghost btn-compact" disabled={disabled} onClick={() => {
          onSelect(null)
          setText('')
          setOpen(true)
          inputRef.current?.focus()
        }}>Сменить</button>}
      </div>
      {!selected && (
        <>
          {open && results.length > 0 && (
            <div className="calendar-choice-list" role="group" aria-label="Результаты поиска">
              {results.map(client => (
                <button key={client.user_id} type="button" className="btn btn-ghost" disabled={disabled}
                  onMouseDown={event => event.preventDefault()} onClick={() => {
                    onSelect(client)
                    setText('')
                    setOpen(false)
                  }}>
                  {client.display_name}{client.city ? ` · ${client.city}` : ''}
                </button>
              ))}
            </div>
          )}
          {search && directory.isError ? (
            <button type="button" className="btn btn-secondary" onClick={() => void directory.refetch()}>
              Повторить поиск по всем клиентам
            </button>
          ) : (
            <small className="muted" role="status">
              {waiting || (loading && !results.length) ? 'Ищем клиентов…'
                : search && !results.length ? 'Совпадений нет. Уточните имя, полный телефон или почту.'
                  : search ? 'Выберите клиента из результатов.'
                    : 'Для поиска по всем клиентам введите от двух символов.'}
            </small>
          )}
        </>
      )}
    </div>
  )
}
