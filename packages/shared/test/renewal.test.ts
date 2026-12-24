// Renewing a sign-in: what is saved, what is sent, and what each answer means.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { refreshTokenOf, renewSignIn, type SavedSignIn } from '../src/renewal'

let saved: string | null
const signIn: SavedSignIn = {
  get: async () => saved,
  set: async (value) => { saved = value },
  delete: async () => { saved = null },
}
const answer = (status: number, body: unknown = {}) => async () => ({ status, ok: status < 300, json: async () => body })
/** An answer whose text is not (all of) what the server wrote. */
const garbled = (text: string) => async () => ({ status: 200, ok: true, json: async () => JSON.parse(text) as unknown })
const lost = async (): ReturnType<ReturnType<typeof answer>> => { throw new TypeError('Failed to fetch') }

beforeEach(() => { saved = 'token-1' })

describe('renewing a sign-in', () => {
  it('saves the next token', async () => {
    const send = vi.fn(answer(200, { refreshToken: 'token-2', accessToken: 'a' }))
    expect(await renewSignIn(signIn, send)).toEqual({ outcome: 'renewed', session: { refreshToken: 'token-2', accessToken: 'a' } })
    expect(send).toHaveBeenCalledWith({ refreshToken: 'token-1', attempt: expect.stringMatching(/^[a-z0-9]{33,}$/) })
    expect(saved).toBe('token-2')
  })

  it('has the key saved before it asks, and repeats it until there is an answer', async () => {
    const asked: unknown[] = []
    const savedWhenAsking: (string | null)[] = []
    const ask = (reply: ReturnType<typeof answer>) => renewSignIn(signIn, (body) => { asked.push(body); savedWhenAsking.push(saved); return reply() })
    expect(await ask(lost)).toEqual({ outcome: 'unknown' })
    expect(await ask(lost)).toEqual({ outcome: 'unknown' })
    expect((await ask(answer(200, { refreshToken: 'token-2' }))).outcome).toBe('renewed')
    expect(asked[1]).toEqual(asked[0])
    expect(asked[2]).toEqual(asked[0])
    const { attempt } = asked[0] as { attempt: string }
    expect(savedWhenAsking[0]).toBe(`token-1.${attempt}`)

    await ask(answer(200, { refreshToken: 'token-3' }))
    expect((asked[3] as { attempt: string }).attempt).not.toBe(attempt)
  })

  it.each([401, 403])('ends when the server says no (%i)', async (status) => {
    expect(await renewSignIn(signIn, answer(status))).toEqual({ outcome: 'ended' })
    expect(saved).toBeNull()
  })

  it.each([429, 500, 502, 503])('keeps the sign-in when the server can’t answer now (%i)', async (status) => {
    expect(await renewSignIn(signIn, answer(status))).toEqual({ outcome: 'unknown' })
    expect(refreshTokenOf(saved!)).toBe('token-1')
  })

  it('keeps the sign-in when the answer breaks off halfway, or is not from our server', async () => {
    expect(await renewSignIn(signIn, garbled('{"refreshTo'))).toEqual({ outcome: 'unknown' })
    expect(await renewSignIn(signIn, garbled('<html>Sign in to this Wi-Fi</html>'))).toEqual({ outcome: 'unknown' })
    expect(refreshTokenOf(saved!)).toBe('token-1')
  })

  it('has nothing to renew when nobody is signed in', async () => {
    saved = null
    const send = vi.fn(lost)
    expect(await renewSignIn(signIn, send)).toEqual({ outcome: 'ended' })
    expect(send).not.toHaveBeenCalled()
  })

  it('repeats the renewal next time when the new token could not be saved', async () => {
    let full = false
    const store = { ...signIn, set: async (value: string) => { if (full) throw new Error('storage is full'); saved = value } }
    const first = await renewSignIn(store, async (body) => { full = true; return answer(200, { refreshToken: 'token-2', body })() })
    expect(first.outcome).toBe('renewed')
    expect(refreshTokenOf(saved!)).toBe('token-1')
    expect(saved).toContain('.')
  })
})
