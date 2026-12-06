/**
 * HTTP client for the platform API, plus the signed-in session.
 *
 * - The access token (15 minutes) lives only in memory.
 * - The refresh token lives in the OS credential store (see platform.ts) and
 *   is swapped for a new pair when the access token expires or on startup.
 * - When the session can't be renewed, listeners are told (the app then shows
 *   the sign-in screen).
 */
import { getDevice, secureStore } from './platform'

export const API_URL = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/$/, '')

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

async function adopt(res: SessionResponse): Promise<Session> {
  accessToken = res.accessToken
  await secureStore.set('refresh_token', res.refreshToken)
  current = { user: res.user, school: res.school }
  listeners.forEach((fn) => fn(current))
  return current
}

async function forget(): Promise<void> {
  accessToken = null
  current = null
  await secureStore.delete('refresh_token').catch(() => {})
  listeners.forEach((fn) => fn(null))
}

async function send(method: string, path: string, body?: unknown, token?: string | null): Promise<Response> {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    return await fetch(`${API_URL}/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'offline', 'Cannot reach the server. Check your internet connection and try again.')
  }
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) {
    const err = data?.error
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
      const res = await send('POST', '/auth/refresh', { refreshToken })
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

/** Calls the API as the signed-in user, renewing the session once if needed. */
export async function request<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res = await send(method, path, body, accessToken)
  if (res.status === 401 && await refreshSession()) {
    res = await send(method, path, body, accessToken)
  }
  if (res.status === 401) await forget()
  return parse<T>(res)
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

export async function signInWithEmail(email: string, password: string, schoolCode?: string): Promise<Session> {
  const device = await getDevice()
  const res = await send('POST', '/auth/login', { email, password, schoolCode: schoolCode || undefined, device })
  return adopt(await parse<SessionResponse>(res))
}

export async function signInWithStaffId(schoolCode: string, staffNo: string, password: string): Promise<Session> {
  const device = await getDevice()
  const res = await send('POST', '/auth/login', { schoolCode, staffNo, password, device })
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
