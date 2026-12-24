// Push notifications to the parents' app through Expo's push service, which
// delivers to both Android (FCM) and iPhone (APNs).
// https://docs.expo.dev/push-notifications/sending-notifications/
import type { Database } from '@sms/db'
import type { CreditMove } from './credit.js'
import { cedis, creditIn } from './fee-accounts.js'
import type { GiveBackMove } from './give-back.js'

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
    const p = await db.withBypass(async (tx) => {
      const payment = await tx.selectFrom('payments as p').innerJoin('students as s', 's.id', 'p.studentId')
        .innerJoin('schools as sc', 'sc.id', 'p.schoolId')
        .select(['p.id', 'p.studentId', 'p.amountMinor', 'p.receiptNo', 'p.invoiceId', 'p.paystackReference', 's.name', 'sc.name as schoolName'])
        .where('p.id', '=', paymentId).where('p.status', '=', 'success').executeTakeFirst()
      // Paid online on a bill that was already paid, or beyond what was left (lib/fee-payments.ts).
      return payment && { ...payment, credit: payment.paystackReference ? await creditIn(tx, payment) : 0 }
    })
    if (!p) return
    await pushToParentsOf(db, push, [p.studentId], {
      title: 'Payment received',
      body: `${p.schoolName} received ${cedis(p.amountMinor)} for ${p.name}${p.receiptNo ? ` (receipt ${p.receiptNo})` : ''}.`
        + (p.credit > 0 ? ` The bill had already been paid, so ${cedis(p.credit)} is kept as credit and the school will be in touch.` : ''),
      data: { screen: 'fees', studentId: p.studentId },
    })
  } catch { /* a missed notification is not worth failing a payment for */ }
}

const GIVEN_BY: Record<GiveBackMove['method'], string> = {
  cash: ' in cash', mobile_money: ' by mobile money', bank_transfer: ' by bank transfer', cheque: ' by cheque', other: '',
}

/** Tells the parent the school recorded giving money back, so they can say if they never got it. Never throws. */
export async function notifyGivenBack(db: Database, push: Push, move: GiveBackMove): Promise<void> {
  try {
    const pupil = await db.withBypass((tx) => tx.selectFrom('students as s').innerJoin('schools as sc', 'sc.id', 's.schoolId')
      .select(['s.name', 'sc.name as schoolName']).where('s.id', '=', move.studentId).executeTakeFirst())
    if (!pupil) return
    const from = `paid for ${pupil.name}${move.receiptNo ? ` (receipt ${move.receiptNo})` : ''}`
    await pushToParentsOf(db, push, [move.studentId], {
      title: move.undone ? 'Correction: money not given back' : 'Money given back',
      body: (move.undone
        ? `${pupil.schoolName} corrected its records: ${cedis(move.amountMinor)} ${from} was not given back after all.`
        : `${pupil.schoolName} recorded giving you back ${cedis(move.amountMinor)}${GIVEN_BY[move.method]}, ${from}. If you did not receive it, contact the school.`)
        + (move.bill && move.bill.owedMinor > 0 ? ` ${cedis(move.bill.owedMinor)} is owed on bill ${move.bill.invoiceNo}.` : '')
        + (move.creditMinor > 0 ? ` Credit with the school: ${cedis(move.creditMinor)}.` : ''),
      data: { screen: 'fees', studentId: move.studentId },
    })
  } catch { /* the parent still sees it in the app */ }
}

/** Tells the parent their credit was used on a bill, or taken off it again. Never throws. */
export async function notifyCreditMoved(db: Database, push: Push, move: CreditMove): Promise<void> {
  try {
    const pupil = await db.withBypass((tx) => tx.selectFrom('students as s').innerJoin('schools as sc', 'sc.id', 's.schoolId')
      .select(['s.name', 'sc.name as schoolName']).where('s.id', '=', move.studentId).executeTakeFirst())
    if (!pupil) return
    const what = `${cedis(move.amountMinor)} of ${pupil.name}’s credit`
    await pushToParentsOf(db, push, [move.studentId], {
      title: move.used ? 'Credit used on a bill' : 'Credit taken off a bill',
      body: (move.used ? `${pupil.schoolName} used ${what} on bill ${move.invoiceNo}.` : `${pupil.schoolName} took ${what} off bill ${move.invoiceNo}.`)
        + (move.owedMinor > 0 ? ` ${cedis(move.owedMinor)} is ${move.used ? 'still' : 'now'} owed on it.` : ' It is fully paid.')
        + (move.creditMinor > 0 ? ` Credit with the school: ${cedis(move.creditMinor)}.` : ''),
      data: { screen: 'fees', studentId: move.studentId },
    })
  } catch { /* the parent still sees it in the app */ }
}
