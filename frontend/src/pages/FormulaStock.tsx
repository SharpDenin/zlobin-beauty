import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { apiRequest } from '@/shared/api/client'
import { useInventoryBuyer } from '@/shared/lib/commerce'
import { unitLabel } from '@/shared/lib/labels'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import type { InventoryItem } from './inventory-helpers'
import { compareFormula, type ColorRecipe } from './formula-stock'

type Props = { cardId: string; token: string | null; recipe: ColorRecipe }

export function RepeatPreference({ cardId, token, recipe }: Props) {
  const qc = useQueryClient()
  const save = useMutation({
    mutationFn: (requested: boolean) => apiRequest<{ repeat_requested: boolean }>(
      `/v1/clients/id/${cardId}/formulas/${recipe.id}/repeat`,
      { method: 'PUT', token, body: { repeat_requested: requested } },
    ),
    onSuccess: ({ repeat_requested }) => {
      qc.setQueryData<{ items: ColorRecipe[] }>(['client-formulas', cardId], old => old && ({
        ...old, items: old.items.map(item => item.id === recipe.id ? { ...item, repeat_requested } : item),
      }))
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['client-formulas', cardId] }),
  })
  return (
    <section className="card stack-sm" data-testid="formula-preference">
      <h2>Следующее окрашивание</h2>
      <label className="field-check" style={{ minHeight: 44 }}>
        <input type="checkbox" checked={save.isPending ? Boolean(save.variables) : Boolean(recipe.repeat_requested)} disabled={save.isPending}
          onChange={event => save.mutate(event.target.checked)} />
        <span>Как в прошлый раз</span>
      </label>
      <p className="muted" role="status">
        {save.isPending ? 'Сохраняем…' : recipe.repeat_requested
          ? 'Мастер увидит пожелание в вашей карточке и сможет проверить остатки.'
          : 'Попросить мастера повторить окрашивание от ' + new Date(recipe.created_at).toLocaleDateString('ru-RU')}
      </p>
      {save.isError && <ErrorBanner error={save.error} fallbackTitle="Не удалось сохранить пожелание" />}
    </section>
  )
}

export function FormulaStock({ token, recipe, organizationId }: Omit<Props, 'cardId'> & { organizationId: string }) {
  const { orgs, buyerOrgId } = useInventoryBuyer()
  const navigate = useNavigate()
  const [overrides, setOverrides] = useState<Record<number, string>>({})
  const orgId = orgs.data?.items.find(org => org.organization.id === organizationId
    && org.roles.some(role => ['owner', 'admin', 'master'].includes(role)))?.organization.id ?? buyerOrgId
  const warehouse = orgs.data?.items.find(org => org.organization.id === orgId)?.organization.name
  const inventory = useQuery({
    queryKey: ['me-inventory', orgId],
    queryFn: () => apiRequest<{ items: InventoryItem[] }>(`/v1/me/inventory?organization_id=${orgId}`, { token }),
    enabled: Boolean(orgId && token && !recipe.redacted),
    refetchOnMount: 'always',
  })
  const items = inventory.data?.items ?? []
  const { lines, order, unresolved } = compareFormula(recipe, items, overrides)
  return (
    <section className="card stack" data-testid="formula-stock">
      <div>
        <h2>Клиент просит повторить окрашивание</h2>
        <p className="muted">{new Date(recipe.created_at).toLocaleDateString('ru-RU')} · {warehouse || 'Мой склад'}</p>
      </div>
      {recipe.redacted ? <p>Состав скрыт. Проверить расход автоматически нельзя.</p>
        : orgs.isError || inventory.isError ? (
          <ErrorBanner error={orgs.error ?? inventory.error} fallbackTitle="Не удалось проверить склад" />
        ) : orgs.isLoading || inventory.isLoading ? <p>Сверяем со складом…</p>
          : !orgId ? <p>Склад недоступен</p> : (
            <>
              {lines.map(line => (
                <div className="stack-sm" key={line.productId}>
                  <strong>{line.name}</strong>
                  <span className="muted">Нужно {line.required} {unitLabel(line.unit ?? '')} · Есть {line.available} · В пути {line.incoming}</span>
                  <span>{line.qty > 0 ? `Заказать ${line.qty} ${unitLabel(line.unit ?? '')}`
                    : line.required > line.available ? 'Хватит после поставки' : 'В наличии'}</span>
                </div>
              ))}
              {unresolved.map(({ index, part, message, needsProduct }) => (
                <div key={index} className="field">
                  <strong>{part.name} {Number.isFinite(part.qty) && part.qty} {unitLabel(part.unit)}</strong>
                  <span className="muted">{message}</span>
                  {(needsProduct || overrides[index]) && items.length > 0 && (
                    <select aria-label={`Товар для ${part.name}`} value={overrides[index] ?? ''}
                      onChange={event => setOverrides({ ...overrides, [index]: event.target.value })}>
                      <option value="">Не выбран</option>
                      {items.map(row => <option key={row.product_id} value={row.product_id}>
                        {row.brand} {row.product_name} {row.volume_label} {row.sku}
                      </option>)}
                    </select>
                  )}
                </div>
              ))}
              {!lines.length && !unresolved.length && <p>В составе нет дозировок для сверки.</p>}
              {Object.values(overrides).some(Boolean) && (
                <button className="btn btn-ghost" onClick={() => setOverrides({})}>Сбросить выбор товаров</button>
              )}
              {order.length > 0 && (
                <button className="btn btn-primary" type="button" disabled={inventory.isFetching}
                  onClick={() => navigate('/inventory?order=direct', { state: { directOrder: { orgId, items: order } } })}>
                  {order.every(item => !item.productId) ? 'Подобрать у поставщика' : 'Заказать недостающее'}
                </button>
              )}
              <button className="btn btn-secondary" type="button" disabled={inventory.isFetching}
                onClick={() => void inventory.refetch()}>Проверить остатки</button>
            </>
          )}
    </section>
  )
}
