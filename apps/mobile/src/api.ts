// Everything the parents' app asks the platform API (see docs/api.md, "Parents' app").
//
// Sessions: the refresh token lives in the phone's secure storage; the access
// token only in memory. Offline: every successful GET is saved on the phone,
// and shown (marked as saved) when the server can't be reached. Nothing can
// be changed offline.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import type { CheckoutAnswer } from '../../../packages/shared/src/checkout'
import { API_URL } from './config'

// ── Shapes (match the API) ──────────────────────────────────────────────────

export interface Child {
  id: string; name: string; studentNo: string; gender: string; photoUrl: string | null; className: string
  schoolId: string; schoolName: string; schoolCode: string; schoolLogoUrl: string | null
}
export interface Me { parent: { id: string; name: string; phone: string | null }; children: Child[] }
export interface AttendanceCounts { totalDays: number; present: number; absent: number; late: number; excused: number }
export interface ChildOverview {
  id: string; name: string
  currentTerm: { id: string; name: string; academicYear: string } | null
  attendance: AttendanceCounts | null
  owedMinor: number
  latestResults: { termId: string; termName: string; academicYear: string; average: number | null; position: number | null; classSize: number } | null
}
export interface TermResults {
  termId: string; termName: string; academicYear: string; publishedAt: string
  average: number | null; position: number | null; classSize: number; className: string
  results: { subject: string; ca: number; exam: number; total: number; grade: string | null; remark: string | null }[]
  hasReportCard: boolean
}
export interface Attendance { term: { id: string; name: string } | null; counts: AttendanceCounts | null; days: { date: string; status: 'present' | 'absent' | 'late' | 'excused' }[] }
export interface Invoice {
  id: string; invoiceNo: string; termName: string; academicYear: string; issuedAt: string | null; dueOn: string | null
  totalMinor: number; paidMinor: number; balanceMinor: number
  lines: { description: string; amountMinor: number }[]
  payments: { receiptNo: string | null; amountMinor: number; method: string; paidAt: string; online: boolean }[]
}
export interface Fees { onlinePayments: boolean; pricing: { commissionPercent: number; paystackPercent: number }; invoices: Invoice[] }
export interface Notice { id: string; kind: 'general' | 'pta' | 'event' | 'emergency'; title: string; body: string; createdAt: string; schoolName: string; className: string | null }
export interface Checkout { reference: string; authorizationUrl: string; amountMinor: number; feeMinor: number; chargedMinor: number }

// ── Errors ──────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
}
export const isOffline = (e: unknown) => e instanceof ApiError && e.status === 0

// ── Session ─────────────────────────────────────────────────────────────────

const REFRESH_KEY = 'parent_refresh_token'
const CACHE_PREFIX = 'cache:'
let accessToken: string | null = null
let refreshing: Promise<boolean> | null = null
let onSignedOut: () => void = () => {}

/** Called when the session can't be renewed (signed out elsewhere, or expired). */
export function setSignedOutHandler(fn: () => void) { onSignedOut = fn }

async function send(method: string, path: string, body?: unknown, token?: string | null): Promise<Response> {
  try {
    return await fetch(`${API_URL}/v1${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'offline', 'No connection. Showing what was last saved on this phone.')
  }
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? `Something went wrong (${res.status})`)
  return data as T
}

interface SessionResponse { accessToken: string; refreshToken: string; parent: { id: string; name: string } }

async function adopt(session: SessionResponse) {
  accessToken = session.accessToken
  await SecureStore.setItemAsync(REFRESH_KEY, session.refreshToken)
}

/** Renews the session with the saved refresh token. False: the parent must sign in again. */
export function resumeSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const refreshToken = await SecureStore.getItemAsync(REFRESH_KEY)
      if (!refreshToken) return false
      const res = await send('POST', '/parent/auth/refresh', { refreshToken })
      if (res.status === 401) { await SecureStore.deleteItemAsync(REFRESH_KEY); return false }
      await adopt(await parse<SessionResponse>(res))
      return true
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

/** Whether a session is saved on this phone (it may still need renewing). */
export async function hasSavedSession(): Promise<boolean> {
  return (await SecureStore.getItemAsync(REFRESH_KEY)) !== null
}

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res = await send(method, path, body, accessToken)
  if (res.status === 401 && await resumeSession().catch(() => false)) res = await send(method, path, body, accessToken)
  if (res.status === 401) { await signOut(); onSignedOut() }
  return parse<T>(res)
}

/** GET with the phone's saved copy as a fallback when offline. `saved` says which one you got. */
async function get<T>(path: string): Promise<{ data: T; saved: boolean }> {
  try {
    const data = await call<T>('GET', path)
    void AsyncStorage.setItem(CACHE_PREFIX + path, JSON.stringify(data)).catch(() => {})
    return { data, saved: false }
  } catch (err) {
    if (!isOffline(err)) throw err
    const kept = await AsyncStorage.getItem(CACHE_PREFIX + path).catch(() => null)
    if (kept === null) throw err
    return { data: JSON.parse(kept) as T, saved: true }
  }
}

// ── Calls ───────────────────────────────────────────────────────────────────

export const api = {
  requestCode: (phone: string) => send('POST', '/parent/auth/request-code', { phone }).then((r) => parse<{ sent: boolean; message: string }>(r)),
  verifyCode: async (phone: string, code: string) => {
    const session = await send('POST', '/parent/auth/verify', { phone, code }).then((r) => parse<SessionResponse>(r))
    await adopt(session)
    return session.parent
  },
  me: () => get<Me>('/parent/me'),
  child: (id: string) => get<ChildOverview>(`/parent/children/${id}`),
  attendance: (id: string) => get<Attendance>(`/parent/children/${id}/attendance`),
  results: (id: string) => get<TermResults[]>(`/parent/children/${id}/results`),
  reportCardLink: (id: string, termId: string) => call<{ url: string; expiresAt: string }>('POST', `/parent/children/${id}/report-cards/${termId}/link`),
  fees: (id: string) => get<Fees>(`/parent/children/${id}/fees`),
  startPayment: (invoiceId: string, amountMinor?: number) => call<Checkout>('POST', `/parent/invoices/${invoiceId}/checkout`, amountMinor ? { amountMinor } : {}),
  /** What Paystack says about a payment now; src/payments.ts reads it. */
  checkPayment: (reference: string) => call<CheckoutAnswer>('POST', `/parent/checkouts/${encodeURIComponent(reference)}/check`),
  notices: () => get<Notice[]>('/parent/notices'),
  savePushToken: (token: string, platform: 'android' | 'ios') => call<{ saved: boolean }>('PUT', '/parent/push-token', { token, platform }),
  forgetPushToken: (token: string) => call<void>('DELETE', '/parent/push-token', { token }),
}

/** Signs out on the server and forgets everything kept on this phone. */
export async function signOut(): Promise<void> {
  const refreshToken = await SecureStore.getItemAsync(REFRESH_KEY).catch(() => null)
  if (refreshToken) await send('POST', '/auth/logout', { refreshToken }).catch(() => {})
  accessToken = null
  await SecureStore.deleteItemAsync(REFRESH_KEY).catch(() => {})
  const keys = (await AsyncStorage.getAllKeys().catch(() => [] as readonly string[])).filter((k) => k.startsWith(CACHE_PREFIX))
  if (keys.length) await AsyncStorage.multiRemove(keys).catch(() => {})
}
