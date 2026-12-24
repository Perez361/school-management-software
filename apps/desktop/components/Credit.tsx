'use client'
// A pupil's credit on their bills: using it, and taking it off again. Both need
// a connection: two computers offline could use the same credit.
import { useState } from 'react'
import { owedOn } from '@sms/shared/fees'
import { api, type BillCredit, type Invoice } from '@/lib/api'
import { formatAmount, toMinor } from '@/lib/format'
import { useSync } from '@/lib/offline/use-sync'
import { useSendOnce } from '@/lib/use-send-once'
import { errorMessage } from '@/lib/utils'
import { button, field, label, note, small } from './fee-form-styles'

/**
 * Offers a pupil's credit for these bills of theirs: the oldest unpaid one
 * first, for as much as fits. Shows nothing when none of them is owed on.
 */
export function PayWithCredit({ creditMinor, bills, title, onDone }: {
  creditMinor: number
  bills: Invoice[]
  /** What the button says. */
  title: string
  onDone: () => Promise<unknown> | void
}) {
  const owing = bills.filter((b) => b.status !== 'void' && owedOn(b) > 0).sort((a, b) => (a.issuedAt ?? '').localeCompare(b.issuedAt ?? ''))
  const { connection } = useSync()
  const [open, setOpen] = useState(false)
  const [chosenId, setChosenId] = useState('')
  /** null: as much as fits. */
  const [typed, setTyped] = useState<string | null>(null)
  const { submit, busy, error, unanswered, reset } = useSendOnce((sent: { id: string; billId: string; amountMinor: number }) =>
    api.payWithCredit(sent.billId, { id: sent.id, amountMinor: sent.amountMinor }))

  if (creditMinor <= 0 || owing.length === 0) return null
  const bill = owing.find((b) => b.id === chosenId) ?? owing[0]
  const mostMinor = Math.min(creditMinor, owedOn(bill))
  const amount = typed ?? formatAmount(mostMinor).replace(/,/g, '')
  const amountMinor = toMinor(amount) ?? 0
  const problem = amountMinor === 0 ? 'Enter an amount, e.g. 50.00'
    : amountMinor > owedOn(bill) ? `That is more than the GH₵ ${formatAmount(owedOn(bill))} owed on this bill`
      : amountMinor > creditMinor ? `That is more than the GH₵ ${formatAmount(creditMinor)} of credit` : ''

  if (!open) {
    const offline = connection === 'offline'
    return <button type="button" onClick={() => setOpen(true)} disabled={offline} title={offline ? 'Needs a connection' : undefined} style={button(true, offline)}>{title}</button>
  }

  function close() { setOpen(false); setTyped(null); setChosenId(''); reset() }

  function cancel() {
    // It may have been used after all: show what the server has.
    if (unanswered) void onDone()
    close()
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (await submit({ billId: bill.id, amountMinor })) { close(); await onDone() }
  }

  const fixed = busy || unanswered
  const off = busy || (!unanswered && problem !== '')
  return (
    <form onSubmit={save} aria-label="Use credit" style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
      {owing.length > 1 && (
        <div>
          <label htmlFor="credit-bill" style={label}>Bill, and what is owed on it</label>
          <select id="credit-bill" value={bill.id} disabled={fixed} onChange={(e) => { setChosenId(e.target.value); setTyped(null); reset() }} style={field}>
            {owing.map((b) => <option key={b.id} value={b.id}>{b.invoiceNo} · {b.termName} · GH₵ {formatAmount(owedOn(b))}</option>)}
          </select>
        </div>
      )}
      <div>
        <label htmlFor="credit-amount" style={label}>Amount (GH₵){owing.length === 1 && ` for ${bill.invoiceNo}`}</label>
        <input id="credit-amount" inputMode="decimal" value={amount} disabled={fixed} onChange={(e) => { setTyped(e.target.value); reset() }} style={{ ...field, maxWidth: 180 }} />
      </div>
      {!unanswered && (
        <div style={note(problem !== '')}>
          {problem || `${amountMinor === owedOn(bill) ? 'This pays the bill in full' : `GH₵ ${formatAmount(owedOn(bill) - amountMinor)} will still be owed on it`}, and ${amountMinor === creditMinor ? 'no' : `GH₵ ${formatAmount(creditMinor - amountMinor)} of`} credit is left.`}
        </div>
      )}
      {error && <div role="alert" style={note(true)}>{error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="submit" disabled={off} style={button(true, off)}>
          {busy ? 'Saving…' : unanswered ? 'Try again' : problem ? 'Use credit' : `Use GH₵ ${formatAmount(amountMinor)}`}
        </button>
        <button type="button" onClick={cancel} disabled={busy} style={button(false)}>Cancel</button>
      </div>
    </form>
  )
}

/** Takes credit off a bill again, as reversing does for a payment. */
export function TakeOffCredit({ credit, onDone, onError }: {
  credit: BillCredit
  onDone: () => Promise<unknown> | void
  /** Called with '' when it starts, then with what went wrong, if anything did. */
  onError: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  async function takeOff() {
    const reason = prompt(`Take GH₵ ${formatAmount(credit.amountMinor)} of credit off this bill? The bill will owe it again, and the pupil gets the credit back.\n\nWhy is it being taken off? (e.g. wrong bill)`)
    if (!reason || reason.trim().length < 3) return
    setBusy(true); onError('')
    try { await api.takeBackCredit(credit.id, reason.trim()); await onDone() }
    catch (e: unknown) { onError(errorMessage(e)) }
    finally { setBusy(false) }
  }
  return <button type="button" onClick={takeOff} disabled={busy} style={{ ...small, color: '#b91c1c' }}>{busy ? '…' : 'Take off'}</button>
}
