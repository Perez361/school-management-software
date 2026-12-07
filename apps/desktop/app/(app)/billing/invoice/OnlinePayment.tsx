'use client'
// Taking a fee payment online for a parent at the school: Paystack's page opens
// in a payment window, the parent pays by mobile money or card, and this waits until
// Paystack confirms it. The parent pays Paystack's fee on top (D14). Parents
// will pay the same way from the parents' app.
import { useEffect, useState } from 'react'
import { CheckCircle2, Clock, ExternalLink } from 'lucide-react'
import { api, type OnlinePrice } from '@/lib/api'
import { formatAmount, toMinor } from '@/lib/format'
import { onPaymentWindowFinished, openPaymentPage } from '@/lib/platform'

const POLL_MS = 5_000
const label: React.CSSProperties = { display: 'block', fontFamily: 'system-ui', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }
const input: React.CSSProperties = { width: '100%', padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'system-ui', fontSize: 13, color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box' }
const text: React.CSSProperties = { fontFamily: 'system-ui', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }
const button = (primary: boolean): React.CSSProperties => ({
  padding: '9px 16px', borderRadius: 8, border: primary ? 'none' : '1px solid var(--border)', background: primary ? 'var(--navy)' : 'var(--surface)',
  color: primary ? 'var(--gold-pale)' : 'var(--navy)', fontFamily: 'system-ui', fontSize: 13, fontWeight: 700, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', gap: 6,
})

export function OnlinePaymentPanel({ invoiceId, balanceMinor, onPaid, onClose }: {
  invoiceId: string
  balanceMinor: number
  onPaid: () => void
  onClose: () => void
}) {
  const [amount, setAmount] = useState(formatAmount(balanceMinor).replace(/,/g, ''))
  const [email, setEmail] = useState('')
  const [price, setPrice] = useState<OnlinePrice | null>(null)
  const [waiting, setWaiting] = useState<{ reference: string; chargedMinor: number } | null>(null)
  const [receiptNo, setReceiptNo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const amountMinor = toMinor(amount)
  const amountProblem = amountMinor === null ? 'Enter an amount, e.g. 450.00'
    : amountMinor < 100 ? 'Online payments must be at least GH₵ 1.00'
      : amountMinor > balanceMinor ? `That is more than the GH₵ ${formatAmount(balanceMinor)} owed` : ''

  // What the parent will pay, including Paystack's fee.
  useEffect(() => {
    if (amountProblem || amountMinor === null) return
    let stale = false
    const t = setTimeout(() => {
      api.getOnlinePrice(amountMinor).then((p) => { if (!stale) setPrice(p) }).catch(() => { if (!stale) setPrice(null) })
    }, 300)
    return () => { stale = true; clearTimeout(t) }
  }, [amountMinor, amountProblem])

  // While the parent pays, ask the server every few seconds, and straight away
  // when the payment window reaches its last page.
  useEffect(() => {
    if (!waiting) return
    let stopped = false
    const check = async () => {
      try {
        const r = await api.checkOnlinePayment(waiting.reference)
        if (stopped) return
        if (r.status === 'success') { setReceiptNo(r.receiptNo); setWaiting(null); onPaid() }
        else if (r.status === 'failed' || r.status === 'abandoned') { setWaiting(null); setError('The payment did not go through. Nothing was recorded. You can try again.') }
      } catch { /* offline for a moment: try again next time */ }
    }
    const timer = setInterval(() => void check(), POLL_MS)
    const stopListening = onPaymentWindowFinished(() => void check())
    return () => { stopped = true; clearInterval(timer); stopListening() }
  }, [waiting, onPaid])

  async function start() {
    setError(''); setMessage('')
    if (amountProblem || amountMinor === null) { setError(amountProblem); return }
    setBusy(true)
    try {
      const checkout = await api.startOnlinePayment({ invoiceId, amountMinor, email: email.trim() || undefined })
      await openPaymentPage(checkout.authorizationUrl)
      setWaiting({ reference: checkout.reference, chargedMinor: checkout.chargedMinor })
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function checkNow() {
    if (!waiting) return
    setMessage('')
    try {
      const r = await api.checkOnlinePayment(waiting.reference)
      if (r.status === 'success') { setReceiptNo(r.receiptNo); setWaiting(null); onPaid() }
      else if (r.status === 'failed' || r.status === 'abandoned') { setWaiting(null); setError('The payment did not go through. Nothing was recorded. You can try again.') }
      else setMessage('Paystack has not confirmed the payment yet.')
    } catch (e: unknown) {
      setMessage(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
      <div style={{ padding: '14px 22px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'Georgia, serif', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>
        Take an online payment
      </div>
      <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {receiptNo ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'system-ui', fontSize: 14, fontWeight: 700, color: '#15803d' }}>
              <CheckCircle2 size={18} /> Payment received{receiptNo ? ` · receipt ${receiptNo}` : ''}
            </div>
            <div><button type="button" onClick={onClose} style={button(false)}>Close</button></div>
          </>
        ) : waiting ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'system-ui', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>
              <Clock size={17} /> Waiting for the parent to pay GH₵ {formatAmount(waiting.chargedMinor)}
            </div>
            <div style={text}>
              Paystack’s payment window is open. The parent pays there by mobile money or card; this updates by itself once Paystack confirms it.
            </div>
            {message && <div style={{ ...text, color: '#92400e' }}>{message}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={checkNow} style={button(true)}>I’ve paid — check now</button>
              <button type="button" onClick={() => setWaiting(null)} style={button(false)}>Stop waiting</button>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 14 }}>
              <div>
                <label style={label}>Amount toward the invoice (GH₵)</label>
                <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" style={input} />
              </div>
              <div>
                <label style={label}>Parent’s email for the receipt (optional)</label>
                <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" style={input} placeholder="parent@example.com" />
              </div>
            </div>
            {amountProblem
              ? <div style={{ ...text, color: '#b91c1c' }}>{amountProblem}</div>
              : price && (
                <div style={{ padding: '10px 14px', borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border-soft)', ...text }}>
                  The parent pays <strong style={{ color: 'var(--navy)' }}>GH₵ {formatAmount(price.chargedMinor)}</strong>:
                  GH₵ {formatAmount(price.amountMinor)} toward the invoice plus GH₵ {formatAmount(price.feeMinor)} Paystack fee.
                </div>
              )}
            {error && <div style={{ ...text, color: '#b91c1c' }}>{error}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={start} disabled={busy || !!amountProblem} style={{ ...button(true), opacity: busy || amountProblem ? 0.6 : 1 }}>
                <ExternalLink size={14} /> {busy ? 'Opening Paystack…' : 'Open Paystack to pay'}
              </button>
              <button type="button" onClick={onClose} style={button(false)}>Cancel</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
