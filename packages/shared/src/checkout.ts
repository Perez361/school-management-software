/**
 * Paying school fees online (Paystack), from the payer's side: when to ask the
 * server about a payment, and what each answer means. The parents' app and the
 * school's desktop both use this, so they tell the payer the same thing.
 * Worked out with the checkout prototype (checkout.prototype.html).
 *
 * A watch starts when a payment is opened on Paystack (or when an app finds a
 * payment it remembered). The app asks the server (POST …/check) whenever
 * nextCheckIn() says, gives each answer to afterCheck(), and shows the state:
 *
 *   confirming       Paystack hasn't confirmed it yet: keep asking
 *   waitingApproval  the payer still has to approve it (mobile money prompt, a code)
 *   paid             the money arrived: a receipt (and any part kept as credit)
 *   failed           Paystack refused it, e.g. a declined card: nothing charged
 *   notPaid          the payer left Paystack's page without paying: nothing charged
 *   handedOver       no answer within 15 minutes: stop asking; the notification
 *                    (phone) or the bill (school) shows it if it arrives later
 */

/** What POST …/checkouts/:reference/check answers. */
export interface CheckoutAnswer {
  /** The school's record: pending until Paystack confirms it, or the daily check closes it. */
  status: 'pending' | 'success' | 'failed' | 'abandoned'
  receiptNo: string | null
  /** Paystack's own word for the payment right now ('abandoned', 'ongoing', 'success', …), when the server asked it. */
  paystackStatus?: string | null
  /** The part of the payment the bill no longer needed, kept as credit for the pupil. */
  creditMinor?: number
}

export type CheckoutState =
  | { kind: 'confirming' }
  | { kind: 'waitingApproval' }
  | { kind: 'paid'; receiptNo: string | null; creditMinor: number }
  | { kind: 'failed' }
  | { kind: 'notPaid' }
  | { kind: 'handedOver' }

export interface CheckoutWatch {
  startedAt: number
  /** When the payer left Paystack's page (back in the app, or the payment window closed); null while they may still be on it. */
  backAt: number | null
  /** Checks since the watch started, or since the payer came back. */
  checks: number
  /** Answers in a row, since the payer came back, in which Paystack still had the payment as not started. */
  abandonedInARow: number
  state: CheckoutState
}

/** How long to keep asking after the payer comes back (or after opening, if that is never known). */
export const CHECK_FOR_MS = 15 * 60_000
/** Waits between checks: quick while the payer is likely still at it, then slower. */
const STEPS_MS = [3_000, 3_000, 4_000, 5_000, 5_000, 10_000, 10_000, 15_000, 15_000]
const LATER_MS = 30_000
/**
 * Paystack calls a payment "abandoned" until the payer completes it, so it only
 * means "left without paying" once the payer is back, said this many times in
 * a row, at least this long after they came back.
 */
const NOT_PAID_ANSWERS = 2
const NOT_PAID_AFTER_MS = 5_000

const SETTLED = new Set<CheckoutState['kind']>(['paid', 'failed', 'notPaid', 'handedOver'])

/** True once there is nothing more to ask. */
export const isSettled = (state: CheckoutState) => SETTLED.has(state.kind)

export function startWatch(now: number, { payerBack = false } = {}): CheckoutWatch {
  return { startedAt: now, backAt: payerBack ? now : null, checks: 0, abandonedInARow: 0, state: { kind: 'confirming' } }
}

/** The payer left Paystack's page: ask straight away and often again, for another 15 minutes. */
export function payerBack(watch: CheckoutWatch, now: number): CheckoutWatch {
  if (isSettled(watch.state) || watch.backAt !== null) return watch
  return { ...watch, backAt: now, checks: 0, abandonedInARow: 0 }
}

const deadline = (watch: CheckoutWatch) => (watch.backAt ?? watch.startedAt) + CHECK_FOR_MS

/** What an answer from the server means. */
export function afterCheck(watch: CheckoutWatch, answer: CheckoutAnswer, now: number): CheckoutWatch {
  if (isSettled(watch.state)) return watch
  const checks = watch.checks + 1
  if (answer.status === 'success') {
    return { ...watch, checks, state: { kind: 'paid', receiptNo: answer.receiptNo, creditMinor: answer.creditMinor ?? 0 } }
  }
  if (answer.status === 'failed') return { ...watch, checks, state: { kind: 'failed' } }
  // Closed by the server's daily check: it was never paid.
  if (answer.status === 'abandoned') return { ...watch, checks, state: { kind: 'notPaid' } }

  const abandonedInARow = watch.backAt !== null && answer.paystackStatus === 'abandoned' ? watch.abandonedInARow + 1 : 0
  if (abandonedInARow >= NOT_PAID_ANSWERS && now - watch.backAt! >= NOT_PAID_AFTER_MS) {
    return { ...watch, checks, abandonedInARow, state: { kind: 'notPaid' } }
  }
  if (now >= deadline(watch)) return { ...watch, checks, abandonedInARow, state: { kind: 'handedOver' } }
  const state: CheckoutState = answer.paystackStatus === 'ongoing' ? { kind: 'waitingApproval' } : { kind: 'confirming' }
  return { ...watch, checks, abandonedInARow, state }
}

/** The server could not be asked (no connection, or Paystack unreachable): keep trying until the time is up. */
export function afterCheckFailed(watch: CheckoutWatch, now: number): CheckoutWatch {
  if (isSettled(watch.state)) return watch
  if (now >= deadline(watch)) return { ...watch, state: { kind: 'handedOver' } }
  return { ...watch, checks: watch.checks + 1 }
}

/** Someone stopped waiting: hand over to the notification or the bill. */
export function stopWatch(watch: CheckoutWatch): CheckoutWatch {
  return isSettled(watch.state) ? watch : { ...watch, state: { kind: 'handedOver' } }
}

/** How long to wait before asking again (0: now), or null when there is nothing more to ask. */
export function nextCheckIn(watch: CheckoutWatch, now: number): number | null {
  if (isSettled(watch.state)) return null
  const left = deadline(watch) - now
  if (left <= 0) return 0
  return Math.min(STEPS_MS[watch.checks] ?? LATER_MS, left)
}

export interface CheckoutMessage {
  tone: 'good' | 'info' | 'bad'
  title: string
  text: string
}

/**
 * What to tell people about a payment. `payer`: the parent in the parents'
 * app. `school`: staff at the desktop, with the parent beside them.
 */
export function checkoutMessage(state: CheckoutState, audience: 'payer' | 'school', money: (minor: number) => string): CheckoutMessage {
  const payer = audience === 'payer'
  switch (state.kind) {
    case 'confirming':
      return payer
        ? { tone: 'info', title: 'Checking your payment', text: 'Paystack hasn’t confirmed it yet. This keeps checking for a few minutes.' }
        : { tone: 'info', title: 'Waiting for Paystack', text: 'Paystack hasn’t confirmed the payment yet. This updates by itself.' }
    case 'waitingApproval':
      return payer
        ? { tone: 'info', title: 'Approve the payment', text: 'Approve the mobile money prompt on your phone, or enter the code you were sent. This keeps checking.' }
        : { tone: 'info', title: 'Waiting for the parent to approve', text: 'Paystack is waiting for the parent to approve the payment: the mobile money prompt on their phone, or a code.' }
    case 'paid': {
      const receipt = state.receiptNo ? `Receipt ${state.receiptNo}.` : 'Paid.'
      if (state.creditMinor <= 0) return { tone: 'good', title: 'Payment received', text: payer ? `Thank you. ${receipt}` : receipt }
      return payer
        ? { tone: 'good', title: 'Payment received', text: `Thank you. ${receipt} The bill had already been paid, so ${money(state.creditMinor)} is kept as credit and the school will be in touch.` }
        : { tone: 'good', title: 'Payment received', text: `${receipt} The bill had already been paid, so ${money(state.creditMinor)} is kept as credit: refund it or carry it to next term.` }
    }
    case 'failed':
      return { tone: 'bad', title: 'Not paid', text: 'The payment did not go through. Nothing was charged. You can try again.' }
    case 'notPaid':
      return payer
        ? { tone: 'bad', title: 'Nothing was paid', text: 'You left Paystack’s page before paying. Nothing was charged. Try again when you are ready.' }
        : { tone: 'bad', title: 'Nothing was paid', text: 'The payment window was closed before paying. Nothing was charged. You can try again.' }
    case 'handedOver':
      return payer
        ? { tone: 'info', title: 'Not confirmed yet', text: 'Paystack hasn’t confirmed the payment. If it goes through, you’ll get a notification and it will show on the bill.' }
        : { tone: 'info', title: 'Not confirmed yet', text: 'Paystack hasn’t confirmed the payment. If it goes through, it will show on this bill by itself.' }
  }
}
