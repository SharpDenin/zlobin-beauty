export function clientPhoneHref(phone: string | null | undefined) {
  const number = phone?.trim().replace(/[\s().-]/g, '')
  return number && /^\+?\d{5,15}$/.test(number) ? `tel:${number}` : null
}
