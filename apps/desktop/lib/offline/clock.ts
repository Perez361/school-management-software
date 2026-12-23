/**
 * The time, corrected to the server's clock. School computers often have a
 * wrong clock, and the server keeps the register that was taken later, so the
 * time a change was made has to be right.
 */
const KEY = 'sms_clock_offset'

/** A slower answer says too little about when the server wrote its time. */
const QUICK_MS = 5_000
/** Smaller differences are the journey, not the clock. */
const WORTH_CORRECTING_MS = 5_000

const offset = () => (typeof localStorage === 'undefined' ? 0 : Number(localStorage.getItem(KEY)) || 0)

export const now = (): Date => new Date(Date.now() + offset())

/** Learns the server's clock from an answer's Date header, given how long the answer took. */
export function readServerClock(date: string | null, tookMs: number): void {
  const server = date ? Date.parse(date) : NaN
  if (Number.isNaN(server) || tookMs > QUICK_MS || typeof localStorage === 'undefined') return
  // The header is in whole seconds and was written about halfway through the wait.
  const measured = Math.round(server + 500 - (Date.now() - tookMs / 2))
  if (Math.abs(measured - offset()) > WORTH_CORRECTING_MS) localStorage.setItem(KEY, String(measured))
}
