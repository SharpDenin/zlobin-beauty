import { useState } from 'react'
import { Modal } from '@/shared/ui/Modal'
import { toast } from '@/shared/ui/Toast'
import { resolveManagementTiles, type OwnerTile } from './owner-home-helpers'

type Props = {
  storageKey: string
  choices: OwnerTile[]
  defaults: OwnerTile[]
  children: (tiles: OwnerTile[]) => React.ReactNode
}

function readTiles(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

export function ManagementTiles({ storageKey, choices, defaults, children }: Props) {
  const [saved, setSaved] = useState(() => readTiles(storageKey))
  const [draft, setDraft] = useState<string[] | null>(null)
  const tiles = resolveManagementTiles(saved, choices, defaults)
  const paths = draft ?? []
  const unused = choices.filter(tile => !paths.includes(tile.to))

  function swap(index: number, target: number) {
    const next = [...paths]
    next[index] = paths[target]
    next[target] = paths[index]
    setDraft(next)
  }

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(paths))
    } catch {
      toast('Не удалось сохранить выбор на устройстве. Он действует до перезагрузки.')
    }
    setSaved(paths)
    setDraft(null)
  }

  return (
    <>
      <div className="owner-start-day-head">
        <h2>Управление</h2>
        <button type="button" className="btn btn-ghost btn-compact" aria-label="Настроить плитки"
          onClick={() => setDraft(tiles.map(tile => tile.to))}>Настроить</button>
      </div>
      {children(tiles)}
      <Modal open={draft !== null} onClose={() => setDraft(null)} title="Плитки управления" size="sm">
        <p className="muted">Выберите до четырёх разделов. Стрелки меняют порядок плиток.</p>
        {paths.map((path, index) => {
          const label = choices.find(tile => tile.to === path)?.label
          return (
            <div className="management-tile-row field" key={path}>
              <select aria-label={`Плитка ${index + 1}`} value={path} onChange={event => {
                const value = event.target.value
                const other = paths.indexOf(value)
                if (other >= 0) swap(index, other)
                else setDraft(paths.map((item, i) => i === index ? value : item))
              }}>
                {choices.map(tile => (
                  <option key={tile.to} value={tile.to}>
                    {tile.to === '/salon/settings' ? 'Настройки' : tile.label}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-ghost" aria-label={`Выше: ${label}`} disabled={index === 0} onClick={() => swap(index, index - 1)}>↑</button>
              <button type="button" className="btn btn-ghost" aria-label={`Ниже: ${label}`} disabled={index === paths.length - 1} onClick={() => swap(index, index + 1)}>↓</button>
              <button type="button" className="btn btn-ghost" aria-label={`Убрать: ${label}`} disabled={paths.length === 1} onClick={() => setDraft(paths.filter(p => p !== path))}>×</button>
            </div>
          )
        })}
        {unused.length > 0 && paths.length < 4 && (
          <button type="button" className="btn btn-secondary" onClick={() => setDraft([...paths, unused[0].to])}>Добавить плитку</button>
        )}
        <button type="button" className="btn btn-ghost" onClick={() => setDraft(defaults.map(tile => tile.to))}>Вернуть исходные</button>
        <button type="button" className="btn btn-primary" onClick={save}>Сохранить</button>
      </Modal>
    </>
  )
}
