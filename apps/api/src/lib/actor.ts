import type { Tx } from '@sms/db'

/** Who is making a change: a request's signed-in staff member, or the author of a synced offline change. */
export interface Actor {
  schoolId: string
  userId: string
  role: string
}

export interface AuditEntry {
  action: string
  entity: string
  entityId?: string | null
  data?: Record<string, unknown>
}

export async function writeAudit(tx: Tx, actor: Actor, entry: AuditEntry): Promise<void> {
  await tx.insertInto('auditLog').values({
    schoolId: actor.schoolId,
    userId: actor.userId,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId ?? null,
    data: JSON.stringify(entry.data ?? {}),
  }).execute()
}
