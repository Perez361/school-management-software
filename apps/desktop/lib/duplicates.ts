// Possible duplicate payments: the same money entered twice (the API's
// lib/duplicates.ts finds them; while offline, only this computer's own
// payments can be checked).
import type { InvoiceDetail, PaymentMethod, RecordedPayment } from './api'
import { formatDate, formatMoney, METHOD_LABELS } from './format'
import { ApiError, cachedGet } from './http'
import { possibleDuplicateIn } from './offline/describe'
import { pendingChanges } from './offline/outbox'
import { PENDING_NUMBER } from './offline/overlay'

/** Whether the possible duplicate is all that stopped it, so that the person's answer decides. */
export const onlyDuplicate = (error: { details?: unknown }) =>
  possibleDuplicateIn(error) !== null && !('balanceMinor' in (error.details as object))

/** "GH₵ 200.00 in cash, on 23 Dec 2026 at 10:12 by Kofi Mensah (receipt RCT-000012)" */
export function describePayment(p: RecordedPayment): string {
  const at = new Date(p.paidAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const how = p.online ? 'paid online' : p.method === 'other' ? '' : `by ${(METHOD_LABELS[p.method] ?? p.method).toLowerCase()}`.replace('by cash', 'in cash')
  const receipt = p.receiptNo === PENDING_NUMBER ? 'waiting to be sent' : p.receiptNo && `receipt ${p.receiptNo}`
  return `${formatMoney(p.amountMinor)}${how ? ` ${how}` : ''}, on ${formatDate(p.paidAt)} at ${at}`
    + `${p.recordedBy ? `, recorded by ${p.recordedBy}` : ''}${receipt ? ` (${receipt})` : ''}`
}

/**
 * While offline the server can't be asked, so this looks at what is known
 * here: payments waiting to be sent, and the bill as it was last seen. Throws
 * what the server would. The server still checks when the payment arrives.
 */
export async function checkHere(payment: { studentId: string; invoiceId?: string | null; amountMinor: number; paidAt: string; notDuplicateOf?: string[] }) {
  const same = (p: { id: string; amountMinor: number; paidAt: string }) =>
    // Ghana's time is UTC, so its days are UTC days.
    p.amountMinor === payment.amountMinor && p.paidAt.slice(0, 10) === payment.paidAt.slice(0, 10) && !payment.notDuplicateOf?.includes(p.id)

  type Waiting = { id: string; studentId: string; invoiceId?: string | null; amountMinor: number; method: PaymentMethod; paidAt: string }
  const waiting = pendingChanges('payment.record').map((c) => c.payload as unknown as Waiting)
    .find((p) => p.studentId === payment.studentId && same(p))
  const bill = payment.invoiceId ? await cachedGet<InvoiceDetail>(`/invoices/${payment.invoiceId}`) : undefined
  const recorded = bill?.payments.find((p) => p.status === 'success' && same(p))
  const found = recorded ?? waiting
  if (!found) return
  const possibleDuplicate: RecordedPayment = {
    id: found.id, receiptNo: recorded ? recorded.receiptNo : PENDING_NUMBER, amountMinor: found.amountMinor, method: found.method, paidAt: found.paidAt,
    recordedBy: null, online: Boolean(recorded?.paystackReference), invoiceId: found.invoiceId ?? payment.invoiceId ?? null, invoiceNo: recorded && bill ? bill.invoiceNo : null,
  }
  throw new ApiError(409, 'conflict', 'The same amount was already recorded for this pupil on the same day', { possibleDuplicate })
}
