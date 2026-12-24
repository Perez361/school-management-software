// @vitest-environment jsdom
// Sign-in state: sessions come from the API; the refresh token is kept in
// secure storage (localStorage in a browser) and resumed on startup.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import React from 'react'

const SESSION = {
  accessToken: 'access-1',
  accessTokenExpiresIn: 900,
  refreshToken: 'refresh-1',
  user: { id: 'u1', name: 'Ama Admin', email: 'ama@school.test', role: 'school_admin', appRole: 'admin', features: ['dashboard', 'users'] },
  school: { id: 's1', code: 'ACS', name: 'Ambassadors Christian School', status: 'trial' },
}

function json(status: number, body?: unknown) {
  return Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
}

type FetchCall = { url: string; method: string; body: Record<string, unknown> | undefined; auth: string | undefined }
let calls: FetchCall[] = []
let respond: (call: FetchCall) => Promise<Response>

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  calls = []
  respond = () => json(404)
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const call: FetchCall = {
      url: String(url),
      method: init.method ?? 'GET',
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init.headers as Record<string, string> | undefined)?.Authorization,
    }
    calls.push(call)
    return respond(call)
  })
})
afterEach(() => vi.unstubAllGlobals())

async function renderAuth() {
  const { AuthProvider, useAuth } = await import('../lib/auth-context')
  const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>
  const hook = renderHook(() => useAuth(), { wrapper })
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  return hook
}

describe('starting up', () => {
  it('is signed out when no session is stored', async () => {
    const { result } = await renderAuth()
    expect(result.current.user).toBeNull()
    expect(calls).toEqual([])
  })

  it('resumes a stored session and keeps the rotated refresh token', async () => {
    localStorage.setItem('sms_refresh_token', 'refresh-0')
    respond = (c) => c.url.endsWith('/v1/auth/refresh') ? json(200, SESSION) : json(404)
    const { result } = await renderAuth()
    expect(calls[0].body).toEqual({ refreshToken: 'refresh-0', attempt: expect.any(String) })
    expect(result.current.user?.name).toBe('Ama Admin')
    expect(result.current.school?.code).toBe('ACS')
    expect(localStorage.getItem('sms_refresh_token')).toBe('refresh-1')
  })

  it('forgets a stored session the server no longer accepts', async () => {
    localStorage.setItem('sms_refresh_token', 'revoked')
    respond = () => json(401, { error: { code: 'unauthorized', message: 'Session expired' } })
    const { result } = await renderAuth()
    expect(result.current.user).toBeNull()
    expect(localStorage.getItem('sms_refresh_token')).toBeNull()
  })
})

describe('renewing a session when the answer gets lost', () => {
  const lostAnswer = () => Promise.reject(new TypeError('Failed to fetch'))
  const renewals = () => calls.filter((c) => c.url.endsWith('/auth/refresh')).map((c) => c.body)

  /** Signed in, with an access token that has run out. */
  async function signedInAWhileAgo(renew: () => Promise<Response>) {
    respond = (c) => {
      if (c.url.endsWith('/auth/login')) return json(200, SESSION)
      if (c.url.endsWith('/auth/refresh')) return renew()
      return c.auth === 'Bearer access-2' ? json(200, []) : json(401, { error: { code: 'unauthorized', message: 'Sign in required' } })
    }
    const { result } = await renderAuth()
    await act(() => result.current.loginWithEmail('ama@school.test', 'secret-pass'))
    return result
  }

  it('stays signed in, and asks again the same way', async () => {
    let renew: () => Promise<Response> = lostAnswer
    const result = await signedInAWhileAgo(() => renew())
    const { request } = await import('../lib/http')
    await act(() => expect(request('GET', '/students')).rejects.toMatchObject({ status: 0 }))
    expect(result.current.user?.name).toBe('Ama Admin')

    renew = () => json(200, { ...SESSION, accessToken: 'access-2', refreshToken: 'refresh-2' })
    await act(() => expect(request('GET', '/students')).resolves.toEqual([]))
    expect(renewals()).toHaveLength(2)
    expect(renewals()[1]).toEqual(renewals()[0])
    expect(localStorage.getItem('sms_refresh_token')).toBe('refresh-2')
  })

  it('asks again the same way after the app was closed meanwhile', async () => {
    localStorage.setItem('sms_refresh_token', 'refresh-0')
    respond = () => new Promise(() => {}) // closed before the answer came
    const first = await import('../lib/http')
    void first.refreshSession()
    await waitFor(() => expect(renewals()).toHaveLength(1))

    vi.resetModules()
    respond = () => json(200, SESSION)
    const { result } = await renderAuth()
    expect(result.current.user?.name).toBe('Ama Admin')
    expect(renewals()[1]).toEqual(renewals()[0])
  })

  it.each([
    ['breaks off halfway', () => Promise.resolve(new Response(new ReadableStream({ start: (c) => c.error(new TypeError('network error')) }), { status: 200 }))],
    ['is an error from a server that is restarting', () => json(502)],
    ['says there are too many requests', () => json(429, { error: { code: 'rate_limited', message: 'Too many requests' } })],
  ])('opens as the last user when the answer %s', async (_, renew) => {
    await signedInAWhileAgo(renew)
    vi.resetModules()
    const { result } = await renderAuth()
    expect(result.current.user?.name).toBe('Ama Admin')
    expect(localStorage.getItem('sms_refresh_token')).toMatch(/^refresh-1/)
  })
})

describe('signing in', () => {
  it('signs an admin in by email, sending this computer’s id', async () => {
    respond = () => json(200, SESSION)
    const { result } = await renderAuth()
    await act(() => result.current.loginWithEmail('ama@school.test', 'secret-pass'))
    expect(calls[0].url).toMatch(/\/v1\/auth\/login$/)
    expect(calls[0].body).toMatchObject({ email: 'ama@school.test', password: 'secret-pass', device: { id: expect.any(String), platform: 'web' } })
    expect(result.current.user?.role).toBe('school_admin')
    expect(localStorage.getItem('sms_refresh_token')).toBe('refresh-1')
  })

  it('signs staff in with school code and staff ID', async () => {
    respond = () => json(200, { ...SESSION, user: { ...SESSION.user, role: 'teacher', appRole: 'teacher' } })
    const { result } = await renderAuth()
    await act(() => result.current.loginWithStaffId('ACS', 'STF-0001', 'secret-pass'))
    expect(calls[0].body).toMatchObject({ schoolCode: 'ACS', staffNo: 'STF-0001', password: 'secret-pass' })
    expect(result.current.user?.role).toBe('teacher')
  })

  it('passes the server’s error message to the screen', async () => {
    respond = () => json(401, { error: { code: 'unauthorized', message: 'Incorrect sign-in details' } })
    const { result } = await renderAuth()
    await expect(act(() => result.current.loginWithEmail('x@school.test', 'wrong'))).rejects.toThrow('Incorrect sign-in details')
    expect(result.current.user).toBeNull()
  })

  it('reports a clear message when the server cannot be reached', async () => {
    respond = () => Promise.reject(new TypeError('Failed to fetch'))
    const { result } = await renderAuth()
    await expect(act(() => result.current.loginWithEmail('x@school.test', 'pw'))).rejects.toThrow(/Cannot reach the server/)
  })
})

describe('changing your own password', () => {
  it('goes on with the new session, so this computer stays signed in', async () => {
    respond = (c) => c.url.endsWith('/me/password') ? json(200, { ...SESSION, accessToken: 'access-2', refreshToken: 'refresh-2' })
      : c.url.endsWith('/auth/login') ? json(200, SESSION) : json(200, [])
    const { result } = await renderAuth()
    await act(() => result.current.loginWithEmail('ama@school.test', 'secret-pass'))
    await act(() => result.current.changePassword('secret-pass', 'a-new-password'))
    expect(calls.at(-1)).toMatchObject({
      method: 'PUT', auth: 'Bearer access-1',
      body: { currentPassword: 'secret-pass', newPassword: 'a-new-password', device: { id: (calls[0].body?.device as { id: string }).id } },
    })
    expect(localStorage.getItem('sms_refresh_token')).toBe('refresh-2')
    expect(result.current.user?.name).toBe('Ama Admin')

    const { request } = await import('../lib/http')
    await request('GET', '/students')
    expect(calls.at(-1)?.auth).toBe('Bearer access-2')
  })

  it('keeps the session it has when the server refuses', async () => {
    respond = (c) => c.url.endsWith('/auth/login') ? json(200, SESSION) : json(400, { error: { code: 'validation', message: 'Your current password is not correct' } })
    const { result } = await renderAuth()
    await act(() => result.current.loginWithEmail('ama@school.test', 'secret-pass'))
    await expect(act(() => result.current.changePassword('wrong', 'a-new-password'))).rejects.toThrow('Your current password is not correct')
    expect(result.current.user?.name).toBe('Ama Admin')
    expect(localStorage.getItem('sms_refresh_token')).toBe('refresh-1')
  })
})

describe('signing out', () => {
  it('tells the server and forgets the session', async () => {
    respond = (c) => c.url.endsWith('/logout') ? json(204) : json(200, SESSION)
    const { result } = await renderAuth()
    await act(() => result.current.loginWithEmail('ama@school.test', 'secret-pass'))
    await act(() => result.current.logout())
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { refreshToken: 'refresh-1' } })
    expect(calls.at(-1)?.url).toMatch(/\/v1\/auth\/logout$/)
    expect(result.current.user).toBeNull()
    expect(localStorage.getItem('sms_refresh_token')).toBeNull()
  })
})

describe('expired access tokens', () => {
  it('renews the session once and retries the request', async () => {
    let studentsCalls = 0
    respond = (c) => {
      if (c.url.endsWith('/auth/login')) return json(200, SESSION)
      if (c.url.endsWith('/auth/refresh')) return json(200, { ...SESSION, accessToken: 'access-2', refreshToken: 'refresh-2' })
      if (c.url.includes('/students')) {
        studentsCalls++
        return c.auth === 'Bearer access-2' ? json(200, []) : json(401, { error: { code: 'unauthorized', message: 'Sign in required' } })
      }
      return json(404)
    }
    const { result } = await renderAuth()
    await act(() => result.current.loginWithEmail('ama@school.test', 'secret-pass'))
    const { api } = await import('../lib/api')
    await expect(api.getStudents()).resolves.toEqual([])
    expect(studentsCalls).toBe(2)
    expect(localStorage.getItem('sms_refresh_token')).toBe('refresh-2')
  })

  it('signs out when the session cannot be renewed', async () => {
    respond = (c) => {
      if (c.url.endsWith('/auth/login')) return json(200, SESSION)
      return json(401, { error: { code: 'unauthorized', message: 'Session expired' } })
    }
    const { result } = await renderAuth()
    await act(() => result.current.loginWithEmail('ama@school.test', 'secret-pass'))
    const { api } = await import('../lib/api')
    let failed = false
    // Screens catch request errors; a throw escaping act() would drop the state update.
    await act(async () => { await api.getStudents().catch(() => { failed = true }) })
    expect(failed).toBe(true)
    await waitFor(() => expect(result.current.user).toBeNull())
  })
})

describe('permissions', () => {
  async function signedInAs(role: string) {
    respond = () => json(200, { ...SESSION, user: { ...SESSION.user, role } })
    const hook = await renderAuth()
    await act(() => hook.result.current.loginWithEmail('x@school.test', 'secret-pass'))
    return hook.result.current
  }

  it('lets school admins use every feature', async () => {
    const auth = await signedInAs('school_admin')
    for (const f of ['dashboard', 'students:write', 'billing', 'users', 'settings', 'promotion'] as const) expect(auth.can(f)).toBe(true)
  })

  it('keeps teachers out of fees and user management', async () => {
    const auth = await signedInAs('teacher')
    expect(auth.can('results')).toBe(true)
    expect(auth.can('billing')).toBe(false)
    expect(auth.can('users')).toBe(false)
  })

  it('keeps accountants out of scores', async () => {
    const auth = await signedInAs('accountant')
    expect(auth.can('billing')).toBe(true)
    expect(auth.can('exam-records')).toBe(false)
  })
})
