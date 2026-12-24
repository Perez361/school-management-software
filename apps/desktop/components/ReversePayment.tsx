'use client'
// Taking back a payment that was entered by mistake. One made online can't be a
// mistake at the desk, so it is never reversed: money the parent gets back is
// recorded with GiveBack.
import { useState } from 'react'
import { usedElsewhere } from '@sms/shared/fees'
import { api, type Payment } from '@/lib/api'
import { formatAmount } from '@/lib/format'
import { errorMessage } from '@/lib/utils'
import { small } from './fee-form-styles'

export default function ReversePayment({ payment, onDone, onError }: {
  payment: Payment
  onDone: () => Promise<unknown> | void
  /** Called with '' when it starts, then with what went wrong, if anything did. */
  onError: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  if (payment.status !== 'success' || payment.paystackReference) return null

  async function reverse() {
    // The server refuses these too; said here before asking for a reason.
    if (payment.usedOn?.length) {
      const bills = [...new Set(payment.usedOn.map((u) => u.invoiceNo))].join(' and ')
      onError(`GH₵ ${formatAmount(usedElsewhere(payment))} of this payment was used as credit on ${bills}. Take it off there first.`)
      return
    }
    if (payment.givenBack?.length) { onError('Some of this payment was given back. Undo that first.'); return }
    const reason = prompt(`Reverse payment ${payment.receiptNo ?? ''}? Do this only if it was entered by mistake. If the parent got money back, use “Give back”.\n\nWhy is it being reversed? (e.g. entered twice)`)
    if (!reason || reason.trim().length < 3) return
    setBusy(true); onError('')
    try { await api.reversePayment(payment.id, reason.trim()); await onDone() }
    catch (e: unknown) { onError(errorMessage(e)) }
    finally { setBusy(false) }
  }

  return <button type="button" onClick={reverse} disabled={busy} style={{ ...small, color: '#b91c1c' }}>{busy ? '…' : 'Reverse'}</button>
}
