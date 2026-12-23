import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { apiRequest } from '@/shared/api/client'

export type SchemeField = {
  key: string
  label: string
  type: string
  required: boolean
}

export type SchemeTemplate = {
  id: string
  category_key: string
  version: number
  name: string
  fields: SchemeField[]
}

export type SchemeDose = { name: string; brand: string; qty: string; unit: string; proportion: string }

export function emptySchemeDose(): SchemeDose {
  return { name: '', brand: '', qty: '', unit: 'г', proportion: '' }
}

type Props = {
  appointmentId: string
  accessToken: string | null
  disabled?: boolean
  fieldValues: Record<string, string>
  onFieldChange: (key: string, value: string) => void
  technique: string
  onTechniqueChange: (value: string) => void
  notes: string
  onNotesChange: (value: string) => void
  doses: SchemeDose[]
  onDosesChange: (value: SchemeDose[]) => void
}

export function ServiceSchemeForm({
  appointmentId,
  accessToken,
  disabled,
  fieldValues,
  onFieldChange,
  technique,
  onTechniqueChange,
  notes,
  onNotesChange,
  doses,
  onDosesChange,
}: Props) {
  const templateQuery = useQuery({
    queryKey: ['scheme-template', appointmentId],
    queryFn: () =>
      apiRequest<{ exists: boolean; name?: string; fields?: SchemeField[] }>(
        `/v1/appointments/${appointmentId}/scheme-template`,
        { token: accessToken },
      ),
    enabled: Boolean(appointmentId && accessToken),
  })

  const fields = templateQuery.data?.fields ?? []
  const [validation, setValidation] = useState<Record<string, string>>({})

  useEffect(() => {
    setValidation({})
  }, [fieldValues, technique, doses])

  const showProductRow = useMemo(
    () => fields.some((f) => f.key === 'dye' || f.key === 'product') || templateQuery.data?.exists === false,
    [fields, templateQuery.data?.exists],
  )
  const productKey = fields.some((f) => f.key === 'product') ? 'scheme-material' : 'scheme-product'
  function updateDose(index: number, patch: Partial<SchemeDose>) {
    onDosesChange(doses.map((dose, i) => i === index ? { ...dose, ...patch } : dose))
  }

  if (templateQuery.isLoading) {
    return <div className="state-box">Загрузка шаблона схемы…</div>
  }

  return (
    <div className="stack scheme-form" data-testid="service-scheme-form">
      {templateQuery.data?.name && (
        <p className="muted">
          Шаблон: <strong>{templateQuery.data.name}</strong>
        </p>
      )}
      {fields.map((field) => {
        if (field.key === 'technique') {
          return (
            <div className="field" key={field.key}>
              <label htmlFor={`scheme-${field.key}`}>
                {field.label}
                {field.required && ' *'}
              </label>
              <input
                id={`scheme-${field.key}`}
                value={technique}
                disabled={disabled}
                onChange={(e) => onTechniqueChange(e.target.value)}
                placeholder={field.label}
              />
              {validation[field.key] && <span className="error">{validation[field.key]}</span>}
            </div>
          )
        }
        const value = fieldValues[field.key] ?? ''
        return (
          <div className="field" key={field.key}>
            <label htmlFor={`scheme-${field.key}`}>
              {field.label}
              {field.required && ' *'}
            </label>
            {field.type === 'textarea' ? (
              <textarea
                id={`scheme-${field.key}`}
                value={value}
                disabled={disabled}
                onChange={(e) => onFieldChange(field.key, e.target.value)}
              />
            ) : (
              <input
                id={`scheme-${field.key}`}
                value={value}
                disabled={disabled}
                onChange={(e) => onFieldChange(field.key, e.target.value)}
                placeholder={field.label}
              />
            )}
            {validation[field.key] && <span className="error">{validation[field.key]}</span>}
          </div>
        )
      })}
      {showProductRow && (
        <>
          {doses.map((dose, index) => {
            const suffix = index ? `-${index + 1}` : ''
            return (
              <div key={index} className="stack-sm" role="group" aria-label={`Дозировка ${index + 1}`}>
                {doses.length > 1 && <div className="row between">
                  <strong>Дозировка {index + 1}</strong>
                  <button type="button" className="btn btn-ghost" disabled={disabled}
                    onClick={() => onDosesChange(doses.filter((_, i) => i !== index))}>Убрать</button>
                </div>}
                <div className="field">
                  <label htmlFor={productKey + suffix}>Продукт / материал</label>
                  <input id={productKey + suffix} disabled={disabled} value={dose.name} placeholder="Название, артикул или оттенок"
                    onChange={e => updateDose(index, { name: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor={'scheme-brand' + suffix}>Бренд</label>
                  <input id={'scheme-brand' + suffix} disabled={disabled} value={dose.brand} placeholder="Например, EPICA Professional"
                    onChange={e => updateDose(index, { brand: e.target.value })} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                  <div className="field">
                    <label htmlFor={'scheme-qty' + suffix}>Количество</label>
                    <input id={'scheme-qty' + suffix} disabled={disabled} value={dose.qty} placeholder="30" inputMode="decimal"
                      onChange={e => updateDose(index, { qty: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor={'scheme-unit' + suffix}>Единица</label>
                    <select id={'scheme-unit' + suffix} disabled={disabled} value={dose.unit}
                      onChange={e => updateDose(index, { unit: e.target.value })}>
                      <option>г</option><option>мл</option><option>шт</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor={'scheme-proportion' + suffix}>Пропорция</label>
                    <input id={'scheme-proportion' + suffix} disabled={disabled} value={dose.proportion} placeholder="1:1.5"
                      onChange={e => updateDose(index, { proportion: e.target.value })} />
                  </div>
                </div>
              </div>
            )
          })}
          <button type="button" className="btn btn-secondary" disabled={disabled}
            onClick={() => onDosesChange([...doses, emptySchemeDose()])}>Добавить дозировку</button>
        </>
      )}
      <div className="field">
        <label htmlFor="scheme-notes">Заметки</label>
        <input id="scheme-notes" value={notes} disabled={disabled} onChange={(e) => onNotesChange(e.target.value)} />
      </div>
    </div>
  )
}

export function buildCategoryFields(
  fields: SchemeField[] | undefined,
  fieldValues: Record<string, string>,
  technique: string,
): Record<string, string> {
  const out: Record<string, string> = { ...fieldValues }
  if (fields?.some((f) => f.key === 'technique')) {
    out.technique = technique
  }
  return out
}

export function mapValidationError(message: string, fields: SchemeField[]): string {
  for (const f of fields) {
    if (message.includes(f.label)) {
      return `Заполните поле «${f.label}»`
    }
  }
  if (message.includes('product') || message.includes('material')) {
    return 'Укажите продукт или материал'
  }
  return message
}
