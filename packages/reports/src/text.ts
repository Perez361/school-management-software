// Small text helpers shared by the PDF templates.

/** "male" -> "Male" */
export function capitalise(s: string | null | undefined): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''
}

/** 150000 -> "1,500.00" (pesewas to cedis, no currency sign: the PDFs write GHS). */
export function formatAmount(minor: number): string {
  return (minor / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** Stable small number from a string id (picks the same remark for a student every time). */
export function stableIndex(id: string, modulo: number): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return h % modulo
}

/** Today as the PDFs print it. */
export const printedOn = (date = new Date()) => date.toLocaleDateString('en-GH')

/** A file name without characters Windows refuses. */
export const safeFileName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim()
