'use client'
/**
 * The school's subscription as the app sees it: what plan it is on, until
 * when, and what that allows. Kept in one place for the whole app (banners,
 * the lock screen, the Subscription page), refreshed on sign-in, every few
 * minutes, and whenever the server says the subscription has lapsed.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { currentSession, onSessionChange, onSubscriptionProblem, request } from './http'

export type Access = 'full' | 'read_only' | 'locked' | 'suspended'
export type BillingInterval = 'monthly' | 'quarterly' | 'termly' | 'biannually' | 'annually'

export interface Plan {
  id: string
  code: string
  name: string
  priceMinor: number
  currency: string
  billingInterval: BillingInterval
  seatLimit: number
  deviceLimit: number
  studentLimit: number | null
}

export interface BillingSummary {
  access: Access
  /** When the trial or the paid period ends (or ended). */
  endsAt: string | null
  /** When the account locks if not renewed by then. */
  lockedFrom: string | null
  plan: Plan & { isTrial: boolean }
  usage: { seats: number; devices: number; students: number }
  /** False until the platform has Paystack set up. */
  paymentsEnabled: boolean
}

export type PaymentStatus = 'pending' | 'success' | 'failed' | 'abandoned'

export interface SubscriptionPayment {
  id: string
  reference: string
  amountMinor: number
  currency: string
  status: PaymentStatus
  channel: string | null
  paidAt: string | null
  periodStart: string | null
  periodEnd: string | null
  createdAt: string
  planName: string
}

export const billingApi = {
  summary: () => request<BillingSummary>('GET', '/billing'),
  plans: () => request<Plan[]>('GET', '/billing/plans'),
  payments: () => request<SubscriptionPayment[]>('GET', '/billing/payments'),
  checkout: (planId: string) => request<{ reference: string; authorizationUrl: string }>('POST', '/billing/checkout', { planId }),
  check: (reference: string) =>
    request<{ status: PaymentStatus; billing: BillingSummary }>('POST', `/billing/payments/${encodeURIComponent(reference)}/check`),
}

// ── Shared state ─────────────────────────────────────────────────────────────

let summary: BillingSummary | null = null
const listeners = new Set<() => void>()

export function billingState(): BillingSummary | null {
  return summary
}

export function subscribeBilling(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function setBilling(next: BillingSummary | null): void {
  summary = next
  listeners.forEach((fn) => fn())
}

let loading: Promise<void> | null = null

/** Re-reads the subscription from the server (or this computer's saved copy when offline). */
export function refreshBilling(): Promise<void> {
  if (!currentSession()) return Promise.resolve()
  loading ??= billingApi.summary()
    .then(setBilling)
    .catch(() => {})
    .finally(() => { loading = null })
  return loading
}

if (typeof window !== 'undefined') {
  onSessionChange((s) => { if (s) void refreshBilling(); else setBilling(null) })
  onSubscriptionProblem(() => void refreshBilling())
  setInterval(() => void refreshBilling(), 5 * 60_000)
}

/** The school's subscription, kept up to date. Null until first loaded. */
export function useBilling(): BillingSummary | null {
  const state = useSyncExternalStore(subscribeBilling, billingState, () => null)
  useEffect(() => { void refreshBilling() }, [])
  return state
}

// ── Wording ──────────────────────────────────────────────────────────────────

export const INTERVAL_LABEL: Record<BillingInterval, string> = {
  monthly: 'month',
  quarterly: '3 months',
  termly: 'term (4 months)',
  biannually: '6 months',
  annually: 'year',
}

/** Whole days from now until `iso` (rounded up), or null. */
export function daysUntil(iso: string | null, now = Date.now()): number | null {
  return iso ? Math.ceil((new Date(iso).getTime() - now) / 86_400_000) : null
}

export const CHANNEL_LABEL: Record<string, string> = {
  mobile_money: 'Mobile money',
  card: 'Card',
  bank: 'Bank',
  bank_transfer: 'Bank transfer',
  ussd: 'USSD',
  qr: 'QR',
}
