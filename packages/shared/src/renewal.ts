// @sms/shared/renewal: renewing a sign-in from an app (the school's desktop and
// the parents' app). The server's half is apps/api/src/lib/refresh-tokens.ts.
//
// The saved refresh token works once: renewing swaps it for the next one. The
// answer can get lost on the way (the connection drops, the app is closed), so
// a key for the attempt is saved next to the token before asking. Asking again
// with the same key gets the same answer.

/** Where the app keeps its sign-in: the computer's or phone's secure storage. */
export interface SavedSignIn {
  get(): Promise<string | null>
  set(value: string): Promise<void>
  delete(): Promise<void>
}

/** What this needs of fetch's Response. */
interface Answer {
  status: number
  ok: boolean
  json(): Promise<unknown>
}

export type Renewal<S> =
  | { outcome: 'renewed'; session: S }
  /** The server said no: they have to sign in again. Nothing is saved any more. */
  | { outcome: 'ended' }
  /** No clear answer: they are still signed in, and the next renewal asks again. */
  | { outcome: 'unknown' }

/** The refresh token in what is saved: `token`, or `token.attempt` once a renewal was started. */
export const refreshTokenOf = (saved: string): string => saved.split('.')[0]

/**
 * Renews the saved sign-in. `send` posts the body to the server. Callers wait
 * for a renewal that is under way instead of starting another.
 */
export async function renewSignIn<S extends { refreshToken: string }>(
  signIn: SavedSignIn, send: (body: { refreshToken: string; attempt: string }) => Promise<Answer>,
): Promise<Renewal<S>> {
  const saved = await signIn.get()
  if (!saved) return { outcome: 'ended' }
  const refreshToken = refreshTokenOf(saved)
  const attempt = saved.split('.')[1] ?? newAttempt()
  let session: S
  try {
    await signIn.set(`${refreshToken}.${attempt}`)
    const res = await send({ refreshToken, attempt })
    if (res.status === 401 || res.status === 403) {
      await signIn.delete().catch(() => {})
      return { outcome: 'ended' }
    }
    if (!res.ok) return { outcome: 'unknown' }
    session = await res.json() as S
  } catch {
    return { outcome: 'unknown' }
  }
  // If this can't be saved, the next renewal repeats this one.
  await signIn.set(session.refreshToken).catch(() => {})
  return { outcome: 'renewed', session }
}

/**
 * Tells this attempt from someone else's. It opens nothing without the token
 * it belongs to, so plain random numbers will do (phones have no `crypto`).
 */
function newAttempt(): string {
  const part = () => Math.random().toString(36).slice(2).padEnd(11, '0')
  return part() + part() + part()
}
