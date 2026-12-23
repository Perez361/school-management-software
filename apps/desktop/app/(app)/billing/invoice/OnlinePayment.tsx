'use client'
// Taking a fee payment online for a parent at the school: Paystack's page opens
// in a payment window, the parent pays by mobile money or card, and this
// follows the payment until it settles, with the same checking and wording as
// the parents' app (@sms/shared/checkout). The parent pays Paystack's fee on
// top (D14). A payment in progress is remembered on this computer, so leaving
// the invoice and coming back carries on where it was.
import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, Clock, ExternalLink } from 'lucide-react'
import {
  afterCheck, afterCheckFailed, checkoutMessage, isSettled, nextCheckIn, payerBack, startWatch, stopWatch,
  type CheckoutWatch,
} from '@sms/shared/checkout'
import { api, type OnlinePrice } from '@/lib/api'
import { formatAmount, formatMoney, toMinor } from '@/lib/format'
import { onPaymentWindowClosed, onPaymentWindowFinished, openPaymentPage } from '@/lib/platform'

const label: React.CSSProperties = { display: 'block', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }
const input: React.CSSProperties = { width: '100%', padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box' }
const text: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }
const button = (primary: boolean): React.CSSProperties => ({
  padding: '9px 16px', borderRadius: 8, border: primary ? 'none' : '1px solid var(--border)', background: primary ? 'var(--navy)' : 'var(--surface)',
  color: primary ? 'var(--gold-pale)' : 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 700, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', gap: 6,
})
const TONE = { good: '#15803d', info: 'var(--navy)', bad: '#b91c1c' }

/** A payment being followed, kept on this computer for its invoice. */
interface Following {
  reference: string
  authorizationUrl: string
  chargedMinor: number
  startedAt: number
  /** When the parent left Paystack's page, if known. */
  backAt: number | null
}

const KEPT_FOR_MS = 24 * 60 * 60_000
const keyOf = (invoiceId: string) => `sms_online_payment_${invoiceId}`

/** The payment this computer was following for an invoice, if less than a day old. */
function remembered(invoiceId: string): Following | null {
  try {
    const raw = localStorage.getItem(keyOf(invoiceId))
    const kept = raw ? (JSON.parse(raw) as Following) : null
    return kept && Date.now() - kept.startedAt < KEPT_FOR_MS ? kept : null
  } catch {
    return null
  }
}

function remember(invoiceId: string, following: Following | null) {
  try {
    if (following) localStorage.setItem(keyOf(invoiceId), JSON.stringify(following))
    else localStorage.removeItem(keyOf(invoiceId))
  } catch { /* not kept: following still works until the panel closes */ }
}

/** True while this computer is following an online payment for the invoice: the invoice page reopens the panel. */
export const paymentInProgress = (invoiceId: string) => remembered(invoiceId) !== null

/** Picks up a payment this computer remembered for the invoice, if any. */
function resume(invoiceId: string) {
  const following = remembered(invoiceId)
  return { following, watch: following ? startWatch(Date.now(), { payerBack: following.backAt !== null }) : null }
}

export function OnlinePaymentPanel({ invoiceId, balanceMinor, onPaid, onClose }: {
  invoiceId: string
  balanceMinor: number
  onPaid: () => void
  onClose: () => void
}) {
  const [amount, setAmount] = useState(formatAmount(balanceMinor).replace(/,/g, ''))
  const [email, setEmail] = useState('')
  const [price, setPrice] = useState<OnlinePrice | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // The payment being followed and how far checking it has got. Timers and the
  // payment window's events read the refs; the state is for showing them.
  const [start] = useState(() => resume(invoiceId))
  const [following, setFollowing] = useState<Following | null>(start.following)
  const [watch, setWatch] = useState<CheckoutWatch | null>(start.watch)
  const followingRef = useRef(following)
  const watchRef = useRef(watch)
  const checking = useRef(false)
  const onPaidRef = useRef(onPaid)
  useEffect(() => { onPaidRef.current = onPaid })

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

  /** Moves the checking on; once the payment settles it is no longer remembered. */
  const apply = useCallback((next: CheckoutWatch) => {
    const before = watchRef.current
    watchRef.current = next
    setWatch(next)
    if (before && !isSettled(before.state) && isSettled(next.state)) {
      remember(invoiceId, null)
      if (next.state.kind === 'paid') onPaidRef.current()
    }
  }, [invoiceId])

  const check = useCallback(async () => {
    const f = followingRef.current
    if (!f || !watchRef.current || isSettled(watchRef.current.state) || checking.current) return
    checking.current = true
    try {
      const answer = await api.checkOnlinePayment(f.reference)
      if (watchRef.current) apply(afterCheck(watchRef.current, answer, Date.now()))
    } catch {
      // Offline for a moment, or Paystack unreachable: the next check tries again.
      if (watchRef.current) apply(afterCheckFailed(watchRef.current, Date.now()))
    } finally {
      checking.current = false
    }
  }, [apply])

  /** The parent has left Paystack's page (paid, or closed it): ask straight away. */
  const back = useCallback(() => {
    const f = followingRef.current
    if (!f || !watchRef.current) return
    apply(payerBack(watchRef.current, Date.now()))
    if (f.backAt === null) {
      const next = { ...f, backAt: Date.now() }
      followingRef.current = next
      setFollowing(next)
      remember(invoiceId, next)
    }
    void check()
  }, [apply, check, invoiceId])

  // Ask again on the shared schedule: often at first, then less, for 15 minutes.
  useEffect(() => {
    if (!watch || isSettled(watch.state)) return
    const wait = nextCheckIn(watch, Date.now())
    if (wait === null) return
    const timer = setTimeout(() => void check(), wait)
    return () => clearTimeout(timer)
  }, [watch, check])

  // A remembered payment may have settled while nobody was looking: ask at once.
  useEffect(() => { if (start.watch) void check() }, [start, check])

  // Hear when the payment window reaches its last page, or is closed.
  const reference = following?.reference
  const checkoutUrl = following?.authorizationUrl
  useEffect(() => {
    if (!reference || !checkoutUrl) return
    const stopFinished = onPaymentWindowFinished(back)
    const stopClosed = onPaymentWindowClosed(checkoutUrl, back)
    return () => { stopFinished(); stopClosed() }
  }, [reference, checkoutUrl, back])

  async function open() {
    setError('')
    if (amountProblem || amountMinor === null) { setError(amountProblem); return }
    setBusy(true)
    try {
      const checkout = await api.startOnlinePayment({ invoiceId, amountMinor, email: email.trim() || undefined })
      await openPaymentPage(checkout.authorizationUrl)
      const next: Following = { reference: checkout.reference, authorizationUrl: checkout.authorizationUrl, chargedMinor: checkout.chargedMinor, startedAt: Date.now(), backAt: null }
      remember(invoiceId, next)
      followingRef.current = next
      setFollowing(next)
      const w = startWatch(Date.now())
      watchRef.current = w
      setWatch(w)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  function stopWaiting() {
    if (watchRef.current) apply(stopWatch(watchRef.current))
  }

  const state = watch?.state ?? null
  const message = state ? checkoutMessage(state, 'school', formatMoney) : null
  const waiting = state !== null && !isSettled(state)

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
      <div style={{ padding: '14px 22px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>
        Take an online payment
      </div>
      <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {state?.kind === 'paid' && message ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'var(--font-body)', fontSize: 14, fontWeight: 700, color: '#15803d' }}>
              <CheckCircle2 size={18} /> {message.title}
            </div>
            <div style={text}>{message.text}</div>
            <div><button type="button" onClick={onClose} style={button(false)}>Close</button></div>
          </>
        ) : waiting && following && message ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'var(--font-body)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>
              <Clock size={17} /> Waiting for the parent to pay {formatMoney(following.chargedMinor)}
            </div>
            <div style={text}>
              Paystack’s payment window is open: the parent pays there by mobile money or card.
              <span style={{ display: 'block', marginTop: 6, color: TONE[message.tone], fontWeight: 600 }}>{message.title}: <span style={{ fontWeight: 400 }}>{message.text}</span></span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={back} style={button(true)}>I’ve paid — check now</button>
              <button type="button" onClick={stopWaiting} style={button(false)}>Stop waiting</button>
            </div>
          </>
        ) : (
          <>
            {message && (
              <div style={{ padding: '10px 14px', borderRadius: 8, border: '1px solid var(--border-soft)', ...text, color: TONE[message.tone] }}>
                <strong>{message.title}.</strong> {message.text}
              </div>
            )}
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
              <button type="button" onClick={open} disabled={busy || !!amountProblem} style={{ ...button(true), opacity: busy || amountProblem ? 0.6 : 1 }}>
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
