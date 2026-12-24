// Refresh tokens: what keeps someone signed in, staff and parents alike. Each
// works once: renewing a sign-in swaps its token for the next one.
//
// The answer to a renewal can get lost (the connection drops, the app is
// closed), and then the app only has the old token. So it sends a key of its
// own with it, `attempt`, and the same key again when it repeats the request.
// The next token is made from the two, so a repeat gets the same answer. An
// old token without its key is in someone else's hands: everyone using that
// account is signed out.
import type { Tx } from '@sms/db'
import { z } from 'zod'
import type { Config } from '../config.js'
import { hashRefreshToken, newRefreshToken, nextRefreshToken } from './tokens.js'

export const renewalInput = z.object({
  refreshToken: z.string().min(20).max(200),
  /** Apps from before 2026-12-23 don't send it: a lost answer signs those out. */
  attempt: z.string().min(16).max(100).optional(),
})

interface TokenOwner {
  userId: string
  deviceId: string | null
}

async function saveToken(tx: Tx, config: Config, { userId, deviceId }: TokenOwner, token: string): Promise<{ id: string }> {
  return tx.insertInto('refreshTokens').values({
    userId, deviceId,
    tokenHash: hashRefreshToken(token, config.JWT_REFRESH_SECRET),
    expiresAt: new Date(Date.now() + config.refreshTokenTtlDays * 86_400_000),
  }).returning('id').executeTakeFirstOrThrow()
}

/** The token for a new sign-in. */
export async function issueRefreshToken(tx: Tx, config: Config, owner: TokenOwner): Promise<string> {
  const token = newRefreshToken()
  await saveToken(tx, config, owner, token)
  return token
}

/**
 * Whose sign-in this token renews, or null if it can't be renewed. Check that
 * they may still sign in, then `swap()` for the next token.
 *
 * Don't throw when it answers null: signing a stolen token's owner out has to
 * be saved.
 */
export async function openRenewal(
  tx: Tx, config: Config, { refreshToken, attempt }: z.infer<typeof renewalInput>,
): Promise<(TokenOwner & { swap(): Promise<string> }) | null> {
  const row = await tx.selectFrom('refreshTokens').select(['id', 'userId', 'deviceId', 'expiresAt', 'revokedAt', 'replacedBy'])
    .where('tokenHash', '=', hashRefreshToken(refreshToken, config.JWT_REFRESH_SECRET)).forUpdate().executeTakeFirst()
  if (!row) return null
  const owner = { userId: row.userId, deviceId: row.deviceId }
  const next = attempt ? nextRefreshToken(refreshToken, attempt, config.JWT_REFRESH_SECRET) : newRefreshToken()

  if (row.replacedBy) {
    const given = await tx.selectFrom('refreshTokens').select(['tokenHash', 'expiresAt', 'revokedAt']).where('id', '=', row.replacedBy).executeTakeFirstOrThrow()
    if (given.tokenHash !== hashRefreshToken(next, config.JWT_REFRESH_SECRET)) {
      await signOutEverywhere(tx, row.userId)
      return null
    }
    // A repeat. Once its answer has been used (or signed out) there is nothing to give again.
    return usable(given) ? { ...owner, swap: async () => next } : null
  }

  // Signed out on purpose (by the user, a new password, an administrator): not a sign of theft.
  if (!usable(row)) return null
  return {
    ...owner,
    swap: async () => {
      const { id } = await saveToken(tx, config, owner, next)
      await tx.updateTable('refreshTokens').set({ revokedAt: new Date(), replacedBy: id }).where('id', '=', row.id).execute()
      return next
    },
  }
}

const usable = (token: { revokedAt: Date | null; expiresAt: Date }) => !token.revokedAt && token.expiresAt.getTime() > Date.now()

// ── Signing out ──────────────────────────────────────────────────────────────
// An app notices when it next renews its sign-in, at most 15 minutes later.
//
// Tokens can only be reached inside withBypass. Where the reason for signing
// out is saved inside withSchool, this is a second step that can fail by
// itself. That is fine for an account that was disabled, deleted or given
// another role, because a renewal looks at the account again. It is not for a
// new password: save that in the same transaction.

async function end(tx: Tx, which: 'userId' | 'deviceId' | 'tokenHash', value: string): Promise<void> {
  await tx.updateTable('refreshTokens').set({ revokedAt: new Date() }).where(which, '=', value).where('revokedAt', 'is', null).execute()
}

/** Signs someone out on every computer or phone. */
export const signOutEverywhere = (tx: Tx, userId: string): Promise<void> => end(tx, 'userId', userId)

/** Signs out everyone on one computer. */
export const signOutComputer = (tx: Tx, deviceId: string): Promise<void> => end(tx, 'deviceId', deviceId)

/** Ends the one sign-in this token renews. */
export const signOutToken = (tx: Tx, config: Config, refreshToken: string): Promise<void> =>
  end(tx, 'tokenHash', hashRefreshToken(refreshToken, config.JWT_REFRESH_SECRET))
