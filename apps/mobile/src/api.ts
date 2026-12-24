// Everything the parents' app asks the platform API (see docs/api.md, "Parents' app").
//
// Sessions: the refresh token lives in the phone's secure storage; the access
// token only in memory. Offline: every successful GET is saved on the phone,
// and shown (marked as saved) when the server can't be reached. Nothing can
// be changed offline.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import type {
  CheckoutAnswer, ChildAttendance, ChildFees, ChildOverview, CodeSent, Me, OnlineCheckout, ParentNotice, ParentSessionAnswer, ReportCardLink, TermResults,
} from '../../../packages/shared/src/answers'
import { refreshTokenOf, renewSignIn, type Renewal, type SavedSignIn } from '../../../packages/shared/src/renewal'
import { API_URL } from './config'

// ── What the server answers ─────────────────────────────────────────────────
// Described once, for the server and both apps, in packages/shared/src/answers.ts.
// A field that is optional there may be missing in what this phone kept from before it was added.

export type { Child, ChildOverview, Me, TermResults } from '../../../packages/shared/src/answers'
export type { ChildAttendance as Attendance, ChildFees as Fees, ParentNotice as Notice } from '../../../packages/shared/src/answers'

// ── Errors ──────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
}
export const isOffline = (e: unknown) => e instanceof ApiError && e.status === 0

// ── Session ─────────────────────────────────────────────────────────────────

const REFRESH_KEY = 'parent_refresh_token'
const CACHE_PREFIX = 'cache:'
let accessToken: string | null = null
let renewing: Promise<Renewal<ParentSessionAnswer>['outcome']> | null = null
let onSignedOut: () => void = () => {}

/** Called when the server refuses to renew the session (signed out elsewhere, or expired). */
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
    throw noConnection()
  }
}

const noConnection = () => new ApiError(0, 'offline', 'No connection. Showing what was last saved on this phone.')

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? `Something went wrong (${res.status})`)
  return data as T
}

const savedSignIn: SavedSignIn = {
  get: () => SecureStore.getItemAsync(REFRESH_KEY),
  set: (value) => SecureStore.setItemAsync(REFRESH_KEY, value),
  delete: () => SecureStore.deleteItemAsync(REFRESH_KEY),
}

/** Renews the session with the saved refresh token. One attempt at a time. */
function renew() {
  renewing ??= (async () => {
    try {
      const renewal = await renewSignIn<ParentSessionAnswer>(savedSignIn, (body) => send('POST', '/parent/auth/refresh', body))
      if (renewal.outcome === 'renewed') accessToken = renewal.session.accessToken
      return renewal.outcome
    } finally {
      renewing = null
    }
  })()
  return renewing
}

/** On startup. False: the parent must sign in again. (Offline they carry on with what is saved.) */
export async function resumeSession(): Promise<boolean> {
  return (await renew()) !== 'ended'
}

/** Whether a session is saved on this phone (it may still need renewing). */
export async function hasSavedSession(): Promise<boolean> {
  return (await savedSignIn.get()) !== null
}

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res = await send(method, path, body, accessToken)
  if (res.status === 401) {
    const outcome = await renew()
    if (outcome === 'unknown') throw noConnection() // still signed in: it is asked again next time
    if (outcome === 'renewed') res = await send(method, path, body, accessToken)
    if (res.status === 401) { await signOut(); onSignedOut() }
  }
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
  requestCode: (phone: string) => send('POST', '/parent/auth/request-code', { phone }).then((r) => parse<CodeSent>(r)),
  verifyCode: async (phone: string, code: string) => {
    const session = await send('POST', '/parent/auth/verify', { phone, code }).then((r) => parse<ParentSessionAnswer>(r))
    await savedSignIn.set(session.refreshToken)
    accessToken = session.accessToken
    return session.parent
  },
  me: () => get<Me>('/parent/me'),
  child: (id: string) => get<ChildOverview>(`/parent/children/${id}`),
  attendance: (id: string) => get<ChildAttendance>(`/parent/children/${id}/attendance`),
  results: (id: string) => get<TermResults[]>(`/parent/children/${id}/results`),
  reportCardLink: (id: string, termId: string) => call<ReportCardLink>('POST', `/parent/children/${id}/report-cards/${termId}/link`),
  fees: (id: string) => get<ChildFees>(`/parent/children/${id}/fees`),
  startPayment: (invoiceId: string, amountMinor?: number) => call<OnlineCheckout>('POST', `/parent/invoices/${invoiceId}/checkout`, amountMinor ? { amountMinor } : {}),
  /** What Paystack says about a payment now; src/payments.ts reads it. */
  checkPayment: (reference: string) => call<CheckoutAnswer>('POST', `/parent/checkouts/${encodeURIComponent(reference)}/check`),
  notices: () => get<ParentNotice[]>('/parent/notices'),
  savePushToken: (token: string, platform: 'android' | 'ios') => call<{ saved: boolean }>('PUT', '/parent/push-token', { token, platform }),
  forgetPushToken: (token: string) => call<void>('DELETE', '/parent/push-token', { token }),
}

/** Signs out on the server and forgets everything kept on this phone. */
export async function signOut(): Promise<void> {
  const saved = await savedSignIn.get().catch(() => null)
  if (saved) await send('POST', '/auth/logout', { refreshToken: refreshTokenOf(saved) }).catch(() => {})
  accessToken = null
  await savedSignIn.delete().catch(() => {})
  const keys = (await AsyncStorage.getAllKeys().catch(() => [] as readonly string[])).filter((k) => k.startsWith(CACHE_PREFIX))
  if (keys.length) await AsyncStorage.multiRemove(keys).catch(() => {})
}
