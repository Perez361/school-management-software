// The school's computers: each desktop install that has signed in.
import type { Tx } from '@sms/db'
import { writeAudit, type Actor } from './actor.js'
import { signOutComputer } from './refresh-tokens.js'

/**
 * Takes a computer away from the actor's school: everyone on it is signed out
 * and it can't sign in again. False when the school has no such computer. Only
 * works inside withBypass (see refresh-tokens.ts).
 */
export async function removeComputer(tx: Tx, actor: Actor, deviceId: string, reason?: string): Promise<boolean> {
  const removed = await tx.updateTable('devices').set({ revokedAt: new Date() })
    .where('id', '=', deviceId).where('schoolId', '=', actor.schoolId)
    .where('revokedAt', 'is', null).where('deletedAt', 'is', null)
    .returning('id').executeTakeFirst()
  if (!removed) return false
  await signOutComputer(tx, removed.id)
  await writeAudit(tx, actor, { action: 'device.revoke', entity: 'devices', entityId: removed.id, ...(reason ? { data: { reason } } : {}) })
  return true
}
