'use client'
// Recording that the school gave a parent money back, in cash or by mobile
// money (administrators only). The app moves no money: fees are never refunded
// through Paystack (docs/adr/0005).
import { useState } from 'react'
import Link from 'next/link'
import { leftOf } from '@sms/shared/fees'
import { api, type GiveBackInput, type Payment, type PaymentMethod } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { formatAmount, formatDate, METHOD_LABELS, today, toMinor } from '@/lib/format'
import { useSync } from '@/lib/offline/use-sync'
import { useSendOnce } from '@/lib/use-send-once'
import { errorMessage } from '@/lib/utils'
import { button, field, label, note, small } from './fee-form-styles'

const METHODS: PaymentMethod[] = ['cash', 'mobile_money', 'bank_transfer', 'cheque', 'other']

/**
 * A button that opens a form under the payment, so its row must wrap. Fills in
 * the credit from this payment, or all that is left of it when it has none.
 */
export function GiveBack({ payment, creditMinor, invoiceNo, onDone }: {
  payment: Payment
  /** How much of what is left of the payment is credit: giving that back leaves its bill paid. */
  creditMinor: number
  /** The bill it is on, if any. */
  invoiceNo?: string | null
  onDone: () => Promise<unknown> | void
}) {
  const { can } = useAuth()
  const { connection } = useSync()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState<string | null>(null)
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [givenOn, setGivenOn] = useState(today)
  const [reason, setReason] = useState('')
  const { submit, busy, error, unanswered, reset } = useSendOnce((sent: GiveBackInput) => api.giveBack(payment.id, sent))

  const leftMinor = leftOf(payment)
  if (!can('settings') || payment.status !== 'success' || leftMinor <= 0) return null
  if (!open) {
    const offline = connection === 'offline'
    return (
      <button type="button" onClick={() => setOpen(true)} disabled={offline} title={offline ? 'Needs a connection' : undefined}
        style={{ ...small, color: 'var(--navy)', opacity: offline ? 0.5 : 1, cursor: offline ? 'not-allowed' : 'pointer' }}>Give back</button>
    )
  }

  const amount = typed ?? formatAmount(creditMinor || leftMinor).replace(/,/g, '')
  const amountMinor = toMinor(amount) ?? 0
  const owedAgain = invoiceNo ? Math.max(amountMinor - creditMinor, 0) : 0
  const problem = amountMinor === 0 ? 'Enter an amount, e.g. 50.00'
    : amountMinor > leftMinor ? `Only GH₵ ${formatAmount(leftMinor)} of this payment can be given back` : ''
  const ready = !problem && givenOn !== '' && reason.trim().length >= 3

  function close() { setOpen(false); setTyped(null); setReason(''); setGivenOn(today()); setMethod('cash'); reset() }

  function cancel() {
    // It may have been saved after all: show what the server has.
    if (unanswered) void onDone()
    close()
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (await submit({ amountMinor, method, givenOn, reason: reason.trim() })) { close(); await onDone() }
  }

  const fixed = busy || unanswered
  const off = busy || (!unanswered && !ready)
  const id = (name: string) => `give-back-${name}-${payment.id}`
  return (
    <form onSubmit={save} aria-label="Give back" style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px', background: 'var(--cream)', border: '1px solid var(--border-soft)', borderRadius: 10 }}>
      <div style={note()}>Give the parent the money yourself, then record it here. The app doesn’t send any money.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 12 }}>
        <div>
          <label htmlFor={id('amount')} style={label}>Amount (GH₵)</label>
          <input id={id('amount')} inputMode="decimal" value={amount} disabled={fixed} onChange={(e) => { setTyped(e.target.value); reset() }} style={field} />
        </div>
        <div>
          <label htmlFor={id('method')} style={label}>How</label>
          <select id={id('method')} value={method} disabled={fixed} onChange={(e) => setMethod(e.target.value as PaymentMethod)} style={field}>
            {METHODS.map((m) => <option key={m} value={m}>{METHOD_LABELS[m]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={id('day')} style={label}>Day</label>
          <input id={id('day')} type="date" value={givenOn} max={today()} disabled={fixed} onChange={(e) => { setGivenOn(e.target.value); reset() }} style={field} />
        </div>
      </div>
      <div>
        <label htmlFor={id('reason')} style={label}>Why</label>
        <input id={id('reason')} value={reason} maxLength={500} placeholder="e.g. paid twice" disabled={fixed} onChange={(e) => setReason(e.target.value)} style={field} />
      </div>
      {!unanswered && (
        <div style={note(problem !== '' || owedAgain > 0)}>
          {problem || (owedAgain > 0 ? `GH₵ ${formatAmount(owedAgain)} of this is paying ${invoiceNo}, so the bill will owe it again.`
            : invoiceNo ? `This is credit, so ${invoiceNo} stays paid.` : 'This payment is on no bill, so no bill changes.')}
        </div>
      )}
      {error && <div role="alert" style={note(true)}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="submit" disabled={off} style={button(true, off)}>
          {busy ? 'Saving…' : unanswered ? 'Try again' : problem ? 'Record it' : `Record GH₵ ${formatAmount(amountMinor)} given back`}
        </button>
        <button type="button" onClick={cancel} disabled={busy} style={button(false)}>Cancel</button>
      </div>
    </form>
  )
}

/** Under a payment: how much of it is paying other bills, and what was given back of it. */
export function WhereItWent({ payment, onDone, onError }: {
  payment: Payment
  onDone: () => Promise<unknown> | void
  /** Called with '' when undoing starts, then with what went wrong, if anything did. */
  onError: (message: string) => void
}) {
  const { can } = useAuth()
  const [busy, setBusy] = useState('')
  const { usedOn = [], givenBack = [] } = payment
  if (usedOn.length + givenBack.length === 0) return null

  async function undo(record: { id: string; amountMinor: number }) {
    const why = prompt(`Undo the record that GH₵ ${formatAmount(record.amountMinor)} was given back? Only do this if the school still has the money.\n\nWhy? (e.g. wrong pupil)`)
    if (!why || why.trim().length < 3) return
    setBusy(record.id); onError('')
    try { await api.undoGiveBack(record.id, why.trim()); await onDone() }
    catch (e: unknown) { onError(errorMessage(e)) }
    finally { setBusy('') }
  }

  const link: React.CSSProperties = { color: 'inherit', fontWeight: 600, textDecoration: 'underline', whiteSpace: 'nowrap' }
  return (
    <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#b45309' }}>
      {usedOn.map((u, i) => (
        <div key={i}>GH₵ {formatAmount(u.amountMinor)} used on <Link href={`/billing/invoice?id=${u.invoiceId}`} style={link}>{u.invoiceNo}</Link></div>
      ))}
      {givenBack.map((g) => (
        <div key={g.id} title={g.reason}>
          GH₵ {formatAmount(g.amountMinor)} given back on {formatDate(g.givenOn)} ({(METHOD_LABELS[g.method] ?? g.method).toLowerCase()})
          {can('settings') && <> · <button type="button" onClick={() => undo(g)} disabled={busy !== ''} style={{ ...link, background: 'none', border: 'none', padding: 0, fontFamily: 'inherit', fontSize: 'inherit', cursor: 'pointer' }}>{busy === g.id ? '…' : 'Undo'}</button></>}
        </div>
      ))}
    </div>
  )
}
