import type { MasterCol } from '@/pages/CalendarMastersDay'

type Props = {
  masters: MasterCol[]
  /** null = all masters of the branch */
  selectedIds: string[] | null
  onChange: (next: string[] | null) => void
  loading?: boolean
}

export function CalendarOwnerMasterFilter({ masters, selectedIds, onChange, loading }: Props) {
  const selectedSet = new Set(selectedIds)
  function toggleOne(id: string) {
    const next = new Set(selectedIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    // Keep an explicit single selection even when the branch has only one master.
    onChange([...next])
  }

  return (
    <fieldset className="cal-owner-master-filter" data-testid="calendar-owner-master-filter" aria-label="Фильтр мастеров">
      <legend>Мастера</legend>
      <button
        type="button"
        className="cal-view-tab"
        aria-pressed={selectedIds == null}
        data-testid="calendar-owner-master-all"
        onClick={() => onChange(null)}
      >
        Все мастера
      </button>
      {loading ? <p className="muted" role="status">Загружаем мастеров…</p> : masters.length === 0 ? (
        <p className="muted">В этом филиале нет доступных мастеров.</p>
      ) : (
        <div className="cal-owner-master-options">
          {masters.map((m) => (
            <label key={m.userId} className="cal-owner-master-filter-option">
              <input
                type="checkbox"
                checked={selectedSet.has(m.userId)}
                data-testid={`calendar-owner-master-${m.userId}`}
                onChange={() => toggleOne(m.userId)}
              />
              <span>{m.name}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  )
}
