// The online fee payment in progress: kept on this phone until it settles, and
// checked until it does. When to ask and what each answer means come from
// packages/shared/src/checkout.ts, which the school's desktop uses too, so
// both tell the payer the same thing. Because the payment is saved in the
// phone's storage, opening the app again after the phone closed it mid-payment
// carries on checking.
//
// The shared module is imported by path: this app does not list @sms/shared
// as a dependency (adding one means re-running `pnpm install`).
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useState } from 'react'
import {
  afterCheck, afterCheckFailed, checkoutMessage, isSettled, nextCheckIn, payerBack, startWatch,
  type CheckoutMessage, type CheckoutWatch,
} from '../../../packages/shared/src/checkout'
import { api } from './api'
import { cedis } from './format'

export { isSettled }

export interface PendingPayment {
  reference: string
  invoiceId: string
  childId: string
  childName: string
  /** What the parent pays, Paystack's fee included. */
  chargedMinor: number
  startedAt: number
}

export interface PaymentProgress {
  payment: PendingPayment
  watch: CheckoutWatch
  /** What to tell the parent now. */
  message: CheckoutMessage
}

const KEY = 'payment:in-progress'
/** A payment not settled within a day is left to the bill and the notifications. */
const KEPT_FOR_MS = 24 * 60 * 60_000

let current: { payment: PendingPayment; watch: CheckoutWatch; timer: ReturnType<typeof setTimeout> | null } | null = null
let checking = false
const listeners = new Set<(p: PaymentProgress | null) => void>()

function progress(): PaymentProgress | null {
  return current && { payment: current.payment, watch: current.watch, message: checkoutMessage(current.watch.state, 'payer', cedis) }
}

function tell() {
  const p = progress()
  listeners.forEach((fn) => fn(p))
}

function stopTimer() {
  if (current?.timer) { clearTimeout(current.timer); current.timer = null }
}

function schedule() {
  if (!current) return
  const wait = nextCheckIn(current.watch, Date.now())
  if (wait !== null) current.timer = setTimeout(() => void checkPayment(), wait)
}

/** Follows the payment in progress (null when there is none); called at once with how it is now. */
export function onPaymentProgress(fn: (p: PaymentProgress | null) => void): () => void {
  listeners.add(fn)
  fn(progress())
  return () => { listeners.delete(fn) }
}

/** The payment in progress, kept up to date. */
export function usePaymentProgress(): PaymentProgress | null {
  const [p, setP] = useState<PaymentProgress | null>(progress)
  useEffect(() => onPaymentProgress(setP), [])
  return p
}

/** A payment is about to open on Paystack's page: keep it on the phone in case the app is closed meanwhile. */
export async function rememberPayment(payment: PendingPayment): Promise<void> {
  stopTimer()
  current = { payment, watch: startWatch(Date.now()), timer: null }
  await AsyncStorage.setItem(KEY, JSON.stringify(payment)).catch(() => {})
  tell()
}

/** The parent is back from Paystack's page: ask now, then on the shared schedule. */
export function payerIsBack(): void {
  if (!current) return
  current.watch = payerBack(current.watch, Date.now())
  tell()
  void checkPayment()
}

/** Opening the app: carry on with a payment that was in progress when it closed. */
export async function resumePayment(): Promise<void> {
  if (current) return
  const raw = await AsyncStorage.getItem(KEY).catch(() => null)
  const payment = raw ? (JSON.parse(raw) as PendingPayment) : null
  if (!payment) return
  if (Date.now() - payment.startedAt > KEPT_FOR_MS) { await forgetPayment(); return }
  // The app was not on Paystack's page, so the parent is back from it.
  current = { payment, watch: startWatch(Date.now(), { payerBack: true }), timer: null }
  tell()
  void checkPayment()
}

/** Asks the server about the payment now (also when the app comes back to the front). */
export async function checkPayment(): Promise<void> {
  if (!current || checking || isSettled(current.watch.state)) return
  stopTimer()
  checking = true
  const ref = current.payment.reference
  try {
    const answer = await api.checkPayment(ref)
    if (current?.payment.reference === ref) current.watch = afterCheck(current.watch, answer, Date.now())
  } catch {
    // No connection for a moment: the next check tries again.
    if (current?.payment.reference === ref) current.watch = afterCheckFailed(current.watch, Date.now())
  } finally {
    checking = false
  }
  if (!current || current.payment.reference !== ref) return
  if (isSettled(current.watch.state)) {
    // Handed over after 15 minutes: kept, so opening the app later asks once more.
    if (current.watch.state.kind !== 'handedOver') await AsyncStorage.removeItem(KEY).catch(() => {})
  } else {
    schedule()
  }
  tell()
}

/** The parent has seen how it ended. */
export function dismissPayment(): void {
  stopTimer()
  current = null
  tell()
}

/** Forgets the payment in progress altogether (signing out). */
export async function forgetPayment(): Promise<void> {
  stopTimer()
  current = null
  await AsyncStorage.removeItem(KEY).catch(() => {})
  tell()
}
