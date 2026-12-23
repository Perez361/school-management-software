// Push notifications to the parents' app through Expo's push service, which
// delivers to both Android (FCM) and iPhone (APNs).
// https://docs.expo.dev/push-notifications/sending-notifications/
import type { Database } from '@sms/db'
import { sql } from 'kysely'

export interface PushMessage {
  title: string
  body: string
  /** Read by the app to open the right screen, e.g. { screen: 'notices' }. */
  data?: Record<string, unknown>
}

export interface Push {
  /** Sends to these Expo push tokens; returns tokens Expo says are no longer valid. */
  send(tokens: string[], message: PushMessage): Promise<{ sent: number; invalid: string[] }>
}

const BATCH = 100

export function expoPush(options: { accessToken?: string; url?: string } = {}): Push {
  const url = options.url ?? 'https://exp.host/--/api/v2/push/send'
  return {
    async send(tokens, message) {
      let sent = 0
      const invalid: string[] = []
      for (let i = 0; i < tokens.length; i += BATCH) {
        const batch = tokens.slice(i, i + BATCH)
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              Accept: 'application/json', 'Content-Type': 'application/json',
              ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
            },
            body: JSON.stringify(batch.map((to) => ({ to, title: message.title, body: message.body, data: message.data ?? {}, sound: 'default', priority: 'high', channelId: 'default' }))),
            signal: AbortSignal.timeout(15_000),
          })
          const json = (await res.json().catch(() => null)) as { data?: { status: string; details?: { error?: string } }[] } | null
          json?.data?.forEach((ticket, j) => {
            if (ticket.status === 'ok') sent++
            else if (ticket.details?.error === 'DeviceNotRegistered') invalid.push(batch[j])
          })
        } catch { /* Expo unreachable: the notice is still in the app */ }
      }
      return { sent, invalid }
    },
  }
}

/** For tests and when push is switched off. */
export const noPush: Push = { async send() { return { sent: 0, invalid: [] } } }

/**
 * Sends a message to the parents of these students (every phone they signed
 * in on), and forgets tokens Expo says are dead. Never throws.
 */
export async function pushToParentsOf(db: Database, push: Push, studentIds: string[], message: PushMessage): Promise<number> {
  if (studentIds.length === 0) return 0
  try {
    const rows = await db.withBypass((tx) => tx.selectFrom('students as s')
      .innerJoin('parents as p', 'p.id', 's.parentId')
      .innerJoin('pushTokens as t', 't.userId', 'p.userId')
      .select('t.token').distinct()
      .where('s.id', 'in', studentIds).where('p.deletedAt', 'is', null)
      .execute())
    if (rows.length === 0) return 0
    const { sent, invalid } = await push.send(rows.map((r) => r.token), message)
    if (invalid.length) await db.withBypass((tx) => tx.deleteFrom('pushTokens').where('token', 'in', invalid).execute())
    return sent
  } catch {
    return 0
  }
}

/** "Payment received" to the parent of the student a payment was for. Never throws. */
export async function notifyPaymentReceived(db: Database, push: Push, paymentId: string): Promise<void> {
  try {
    const p = await db.withBypass((tx) => tx.selectFrom('payments as p').innerJoin('students as s', 's.id', 'p.studentId')
      .innerJoin('schools as sc', 'sc.id', 'p.schoolId')
      .leftJoin('invoiceBalances as b', 'b.invoiceId', 'p.invoiceId')
      .select(['p.studentId', 'p.amountMinor', 'p.receiptNo', 'p.invoiceId', 'p.paystackReference', 's.name', 'sc.name as schoolName', 'b.balanceMinor'])
      .where('p.id', '=', paymentId).where(sql<boolean>`p.status = 'success'`).executeTakeFirst())
    if (!p) return
    const cedis = (minor: number) => `GH₵ ${(minor / 100).toFixed(2)}`
    const amount = Number(p.amountMinor)
    // Paid online on a bill that was already paid, or beyond what was left: kept as credit (lib/fee-payments.ts).
    const credit = !p.paystackReference ? 0
      : p.invoiceId === null ? amount : Math.min(amount, Math.max(0, -Number(p.balanceMinor ?? 0)))
    await pushToParentsOf(db, push, [p.studentId], {
      title: 'Payment received',
      body: `${p.schoolName} received ${cedis(amount)} for ${p.name}${p.receiptNo ? ` (receipt ${p.receiptNo})` : ''}.`
        + (credit > 0 ? ` The bill had already been paid, so ${cedis(credit)} is kept as credit and the school will be in touch.` : ''),
      data: { screen: 'fees', studentId: p.studentId },
    })
  } catch { /* a missed notification is not worth failing a payment for */ }
}
