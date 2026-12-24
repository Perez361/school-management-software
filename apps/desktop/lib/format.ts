/** Money is stored in pesewas; these convert to and from what people type and read. */

/** How cedis are written on screen. PDFs keep "GHS": their built-in fonts have no ₵. */
export const CEDI = 'GH₵'

/** 150000 -> "GH₵ 1,500.00" */
export function formatMoney(minor: number, currency = 'GHS'): string {
  const value = (minor / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${currency === 'GHS' ? CEDI : currency} ${value}`
}

/** 150000 -> "1,500.00" (no currency, for tables and PDFs) */
export function formatAmount(minor: number): string {
  return (minor / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** "1,500.5" -> 150050. Returns null if the text is not a valid amount. */
export function toMinor(text: string | number): number | null {
  const cleaned = String(text).replace(/[,\s]/g, '').replace(/^(GHS|GH₵|₵)/i, '')
  if (cleaned === '' || !/^\d+(\.\d{0,2})?$/.test(cleaned)) return null
  return Math.round(Number(cleaned) * 100)
}

/** "2026-09-08" or a Date -> "8 Sep 2026" */
export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const d = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value)
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Today as "YYYY-MM-DD" in local time. */
export function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** How a payment was made, by the API's name for it. */
export const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash', mobile_money: 'Mobile money', bank_transfer: 'Bank transfer', cheque: 'Cheque', card: 'Card', other: 'Other',
}

/** "male" -> "Male" */
export function titleCase(s: string | null | undefined): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''
}

/** Stable small number from a string id (for picking among options deterministically). */
export function stableIndex(id: string, modulo: number): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return h % modulo
}

/** "3 min ago", "yesterday", "8 Dec": how long ago something happened. */
export function timeAgo(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}
