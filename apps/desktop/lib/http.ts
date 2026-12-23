/**
 * HTTP client for the platform API, plus the signed-in session.
 *
 * - The access token (15 minutes) lives only in memory.
 * - The refresh token lives in the OS credential store (see platform.ts) and
 *   is swapped for a new pair when the access token expires or on startup.
 * - When the session can't be renewed, listeners are told (the app then shows
 *   the sign-in screen).
 * - Offline: every GET response is kept on this computer and served when the
 *   server can't be reached, and the last session resumes without a network.
 */
import { API_URL } from './config'
import { readServerClock } from './offline/clock'
import { markOffline, markOnline } from './offline/connection'
import { local } from './offline/store'
import { getDevice, secureStore } from './platform'

export { API_URL }

/** Who was signed in last (not secret): lets the app open offline. */
const PROFILE_KEY = 'sms_session_profile'


export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}

export interface SessionUser {
  id: string
  name: string
  email: string | null
  role: string
  appRole: 'admin' | 'teacher' | 'accountant' | null
  features: string[]
}

export interface SessionSchool {
  id: string
  code: string
  name: string
  status: string
}

export interface Session {
  user: SessionUser
  school: SessionSchool
}

interface SessionResponse extends Session {
  accessToken: string
  accessTokenExpiresIn: number
  refreshToken: string
}

let accessToken: string | null = null
let current: Session | null = null
let refreshing: Promise<boolean> | null = null
const listeners = new Set<(s: Session | null) => void>()

export function onSessionChange(fn: (s: Session | null) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function currentSession(): Session | null {
  return current
}

const subscriptionListeners = new Set<() => void>()

/** Called when the server refuses a request because the school's subscription has lapsed. */
export function onSubscriptionProblem(fn: () => void): () => void {
  subscriptionListeners.add(fn)
  return () => subscriptionListeners.delete(fn)
}

async function adopt(res: SessionResponse): Promise<Session> {
  accessToken = res.accessToken
  await secureStore.set('refresh_token', res.refreshToken)
  current = { user: res.user, school: res.school }
  if (typeof localStorage !== 'undefined') localStorage.setItem(PROFILE_KEY, JSON.stringify(current))
  listeners.forEach((fn) => fn(current))
  return current
}

async function forget(): Promise<void> {
  accessToken = null
  current = null
  await secureStore.delete('refresh_token').catch(() => {})
  if (typeof localStorage !== 'undefined') localStorage.removeItem(PROFILE_KEY)
  listeners.forEach((fn) => fn(null))
}

/** No network at startup: carry on as the last signed-in user (data comes from this computer). */
function resumeOffline(): boolean {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(PROFILE_KEY) : null
  if (!saved) return false
  current = JSON.parse(saved) as Session
  listeners.forEach((fn) => fn(current))
  return true
}

const cacheKey = (path: string) => current ? `${current.school.id}:${current.user.id}:${path}` : null

/** The last response this computer saw for a GET path (any age), or undefined. */
export async function cachedGet<T>(path: string): Promise<T | undefined> {
  const key = cacheKey(path)
  return key ? local.get<T>('cache', key).catch(() => undefined) : undefined
}

/** No answer: the server may or may not have received the request. */
function unreachable(): never {
  markOffline()
  throw new ApiError(0, 'offline', 'Cannot reach the server. Check your internet connection and try again.')
}

async function send(method: string, path: string, body?: unknown, token?: string | null, timeoutMs?: number): Promise<Response> {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  const started = performance.now()
  let res: Response
  try {
    res = await fetch(`${API_URL}/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    })
  } catch {
    return unreachable()
  }
  markOnline()
  // Not from a GET: the browser may answer those from its own store, with an old time.
  if (method !== 'GET') readServerClock(res.headers.get('date'), performance.now() - started)
  return res
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T
  const text = await res.text().catch(unreachable) // the connection dropped halfway
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) {
    const err = data?.error
    if (err?.code === 'subscription_inactive') subscriptionListeners.forEach((fn) => fn())
    throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? `Request failed (${res.status})`, err?.details)
  }
  return data as T
}

/** Swaps the stored refresh token for a new session. One attempt at a time. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const refreshToken = await secureStore.get('refresh_token')
      if (!refreshToken) return false
      let res: Response
      try {
        res = await send('POST', '/auth/refresh', { refreshToken })
      } catch (err) {
        if (err instanceof ApiError && err.status === 0) return resumeOffline()
        throw err
      }
      if (res.status === 401 || res.status === 403) {
        await forget()
        return false
      }
      await adopt(await parse<SessionResponse>(res))
      return true
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

/**
 * Downloads a file (a generated PDF) as the signed-in user. Not cached: files
 * are only available online. Returns the bytes and the server's file name.
 */
export async function downloadFile(path: string): Promise<{ blob: Blob; fileName: string | null }> {
  let res = await send('GET', path, undefined, accessToken)
  if (res.status === 401 && await refreshSession()) res = await send('GET', path, undefined, accessToken)
  if (!res.ok) await parse(res) // throws the server's error
  const disposition = res.headers.get('content-disposition') ?? ''
  const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? null
  return { blob: await res.blob(), fileName }
}

/**
 * Calls the API as the signed-in user, renewing the session once if needed.
 * GETs: the response is kept on this computer; when the server can't be
 * reached, the kept copy is returned instead. Waits as long as the server
 * takes, unless given `timeoutMs`.
 */
export async function request<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, { timeoutMs }: { timeoutMs?: number } = {},
): Promise<T> {
  try {
    let res = await send(method, path, body, accessToken, timeoutMs)
    if (res.status === 401 && await refreshSession()) {
      res = await send(method, path, body, accessToken, timeoutMs)
    }
    if (res.status === 401) await forget()
    const data = await parse<T>(res)
    if (method === 'GET') {
      const key = cacheKey(path)
      if (key) void local.set('cache', key, data).catch(() => {})
    }
    return data
  } catch (err) {
    if (method === 'GET' && err instanceof ApiError && err.status === 0) {
      const kept = await cachedGet<T>(path)
      if (kept !== undefined) return kept
      throw new ApiError(0, 'offline', 'You are offline and this has not been opened on this computer yet. It will load when the connection returns.')
    }
    throw err
  }
}

/** Builds `?a=1&b=2`, leaving out empty values. */
export function query(params: Record<string, string | number | boolean | null | undefined>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
  }
  const s = q.toString()
  return s ? `?${s}` : ''
}

// ── Sign-in ──────────────────────────────────────────────────────────────────

/**
 * `replaceDeviceId`: when the school's plan has no room for another computer,
 * an admin can remove one of the school's computers (the server lists them in
 * the error's details) to sign in on this one.
 */
export async function signInWithEmail(email: string, password: string, schoolCode?: string, replaceDeviceId?: string): Promise<Session> {
  const device = await getDevice()
  const res = await send('POST', '/auth/login', { email, password, schoolCode: schoolCode || undefined, device, replaceDeviceId })
  return adopt(await parse<SessionResponse>(res))
}

export async function signInWithStaffId(schoolCode: string, staffNo: string, password: string, replaceDeviceId?: string): Promise<Session> {
  const device = await getDevice()
  const res = await send('POST', '/auth/login', { schoolCode, staffNo, password, device, replaceDeviceId })
  return adopt(await parse<SessionResponse>(res))
}

export interface SignUpInput {
  school: { name: string; code: string; phone?: string; email?: string; address?: string }
  admin: { name: string; email: string; password: string }
}

export async function signUpSchool(input: SignUpInput): Promise<Session> {
  const device = await getDevice()
  const res = await send('POST', '/signup', { ...input, device })
  return adopt(await parse<SessionResponse>(res))
}

export async function signOut(): Promise<void> {
  const refreshToken = await secureStore.get('refresh_token').catch(() => null)
  if (refreshToken) await send('POST', '/auth/logout', { refreshToken }).catch(() => {})
  await forget()
}
