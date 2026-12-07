/**
 * Ghana mobile numbers in one form, 233XXXXXXXXX, as Arkesel wants them and as
 * the database's app.gh_phone() compares them. Null if it isn't one.
 *   '024 123 4567' · '+233 24 123 4567' · '00233241234567' -> '233241234567'
 */
export function ghPhone(input: string | null | undefined): string | null {
  const d = (input ?? '').replace(/[^0-9]/g, '')
  if (/^00233[0-9]{9}$/.test(d)) return d.slice(2)
  if (/^233[0-9]{9}$/.test(d)) return d
  if (/^0[0-9]{9}$/.test(d)) return `233${d.slice(1)}`
  if (/^[0-9]{9}$/.test(d)) return `233${d}`
  return null
}

/** 233241234567 -> '024 ••• 4567' (for messages that must not show the whole number). */
export function maskedPhone(phone: string): string {
  const local = phone.startsWith('233') ? `0${phone.slice(3)}` : phone
  return `${local.slice(0, 3)} ••• ${local.slice(-4)}`
}
