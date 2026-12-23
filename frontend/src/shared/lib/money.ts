export function formatOrderMoney(minor: number): string {
  const cents = minor % 100 !== 0
  const value = (minor / 100).toLocaleString('ru-RU', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 })
  return `${value} ₽`
}

export function formatMoney(minor: number, currency = 'RUB'): string {
  const value = Math.round(minor / 100)
  if (currency === 'RUB') return `${value.toLocaleString('ru-RU')} ₽`
  return `${value.toLocaleString('ru-RU')} ${currency}`
}
