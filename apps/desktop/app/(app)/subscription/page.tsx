'use client'
// The school's plan: what it is on, how much of it is used, paying for the
// next period through Paystack (mobile money, card or bank), and past payments.
import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Clock, CreditCard, ExternalLink } from 'lucide-react'
import {
  billingApi, CHANNEL_LABEL, daysUntil, INTERVAL_LABEL, setBilling, useBilling,
  type BillingSummary, type Plan, type SubscriptionPayment,
} from '@/lib/billing'
import { formatDate, formatMoney } from '@/lib/format'
import { onPaymentWindowFinished, openPaymentPage } from '@/lib/platform'

const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }
const head: React.CSSProperties = { padding: '13px 20px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }
const body: React.CSSProperties = { padding: '16px 20px', fontFamily: 'var(--font-body)', fontSize: 13 }
const btn: React.CSSProperties = { padding: '9px 16px', borderRadius: 9, border: 'none', background: 'var(--navy)', color: 'var(--gold-pale)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 700, cursor: 'pointer' }
const quiet: React.CSSProperties = { padding: '7px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }

/** Checking for the payment stops after this long; the admin can still check by hand. */
const POLL_MS = 5_000
const GIVE_UP_MS = 15 * 60_000

const RED = '#b91c1c'
const AMBER = '#b45309'
const GREEN = '#15803d'

function status(b: BillingSummary): [string, string, string] {
  const days = daysUntil(b.endsAt) ?? 0
  const left = `${days} day${days === 1 ? '' : 's'} left`
  const ends = formatDate(b.endsAt)
  switch (b.access) {
    case 'suspended': return ['Not active', 'This school’s account has been turned off. Contact support.', RED]
    case 'locked': return ['Locked', `Ended on ${ends}. Pay below to unlock; nothing has been deleted.`, RED]
    case 'read_only': return ['Payment overdue', `Ended on ${ends}. Changes are paused, and the account locks on ${formatDate(b.lockedFrom)}.`, RED]
    default: return b.plan.isTrial
      ? ['Trial', `Ends on ${ends} (${left}).`, AMBER]
      : ['Active', `Paid until ${ends} (${left}).`, GREEN]
  }
}

function Meter({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const over = limit !== null && used >= limit
  return (
    <div style={{ flex: '1 1 180px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
        <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
        <span style={{ fontWeight: 700, color: over ? RED : 'var(--navy)' }}>{limit === null ? `${used} · no limit` : `${used} of ${limit}`}</span>
      </div>
      <div style={{ height: 6, borderRadius: 3, background: 'var(--border-soft)' }}>
        <div style={{ height: 6, borderRadius: 3, width: `${limit ? Math.min(100, (used / limit) * 100) : 0}%`, background: over ? RED : 'var(--gold)' }} />
      </div>
    </div>
  )
}

const limitText = (n: number | null, what: string) => (n === null ? `Unlimited ${what}` : `${n} ${what}`)

const PAYMENT_STATUS: Record<SubscriptionPayment['status'], [string, string]> = {
  success: ['Paid', GREEN],
  pending: ['Not completed', 'var(--text-muted)'],
  abandoned: ['Not completed', 'var(--text-muted)'],
  failed: ['Failed', RED],
}

export default function SubscriptionPage() {
  const billing = useBilling()
  const [plans, setPlans] = useState<Plan[] | null>(null)
  const [payments, setPayments] = useState<SubscriptionPayment[]>([])
  const [paying, setPaying] = useState<{ reference: string; url: string; planName: string } | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadPayments = useCallback(() => billingApi.payments().then(setPayments).catch(() => {}), [])

  useEffect(() => {
    billingApi.plans().then(setPlans).catch((e: Error) => { setPlans([]); setError(e.message) })
    void loadPayments()
  }, [loadPayments])

  const check = useCallback(async (reference: string, silent: boolean) => {
    try {
      const res = await billingApi.check(reference)
      setBilling(res.billing)
      if (res.status === 'success') {
        setPaying(null)
        setError('')
        setNotice(`Payment received. The subscription now runs until ${formatDate(res.billing.endsAt)}.`)
        void loadPayments()
      } else if (res.status === 'failed') {
        setPaying(null)
        setError('The payment did not go through. Nothing was charged; you can try again.')
        void loadPayments()
      } else if (!silent) {
        setError('Paystack has not confirmed the payment yet. If you have paid, wait a moment and check again.')
      }
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : 'Could not check the payment')
    }
  }, [loadPayments])

  // While the admin pays in the payment window, ask every few seconds whether it
  // went through, and straight away when the window reaches its last page.
  useEffect(() => {
    if (!paying) return
    const startedAt = Date.now()
    const timer = setInterval(() => {
      if (Date.now() - startedAt > GIVE_UP_MS) clearInterval(timer)
      else void check(paying.reference, true)
    }, POLL_MS)
    const stopListening = onPaymentWindowFinished(() => void check(paying.reference, true))
    return () => { clearInterval(timer); stopListening() }
  }, [paying, check])

  async function pay(plan: Plan) {
    setBusy(plan.id)
    setError('')
    setNotice('')
    try {
      const { reference, authorizationUrl } = await billingApi.checkout(plan.id)
      setPaying({ reference, url: authorizationUrl, planName: plan.name })
      await openPaymentPage(authorizationUrl)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the payment')
    } finally {
      setBusy('')
    }
  }

  async function checkNow() {
    if (!paying) return
    setBusy('check')
    try { await check(paying.reference, false) } finally { setBusy('') }
  }

  const [label, detail, color] = billing ? status(billing) : ['', '', '']

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)' }}>
        <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(20px,4vw,26px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Subscription</h1>
        <p style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
          Your school’s plan, and paying for it by mobile money, card or bank through Paystack.
        </p>
      </div>

      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', maxWidth: 900, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {error && <div role="alert" style={{ ...card, ...body, background: '#fef2f2', borderColor: '#fecaca', color: RED, fontWeight: 600 }}>{error}</div>}
        {notice && (
          <div role="status" style={{ ...card, ...body, background: '#f0fdf4', borderColor: '#bbf7d0', color: GREEN, fontWeight: 600, display: 'flex', gap: 8, alignItems: 'center' }}>
            <CheckCircle2 size={16} /> {notice}
          </div>
        )}

        {billing && (
          <div style={card}>
            <div style={head}>Current plan</div>
            <div style={{ ...body, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
                <span style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{billing.plan.name}</span>
                <span style={{ padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700, color, background: `${color}14`, border: `1px solid ${color}40` }}>{label}</span>
              </div>
              <div style={{ color: 'var(--text-secondary)' }}>{detail}</div>
              <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
                <Meter label="Staff logins" used={billing.usage.seats} limit={billing.plan.seatLimit} />
                <Meter label="Computers" used={billing.usage.devices} limit={billing.plan.deviceLimit} />
                <Meter label="Active students" used={billing.usage.students} limit={billing.plan.studentLimit} />
              </div>
            </div>
          </div>
        )}

        {paying && (
          <div style={{ ...card, borderColor: 'var(--gold)' }}>
            <div style={{ ...head, display: 'flex', alignItems: 'center', gap: 8 }}><Clock size={15} /> Waiting for your payment</div>
            <div style={{ ...body, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                The Paystack payment window for <strong>{paying.planName}</strong> is open. Pay there by mobile
                money, card or bank; this page updates by itself once Paystack confirms it.
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button onClick={checkNow} disabled={busy !== ''} style={quiet}>{busy === 'check' ? 'Checking…' : 'I have paid: check now'}</button>
                <button onClick={() => void openPaymentPage(paying.url).catch((e: Error) => setError(e.message))} style={{ ...quiet, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ExternalLink size={13} /> Open the payment window again
                </button>
                <button onClick={() => setPaying(null)} style={{ ...quiet, color: 'var(--text-muted)' }}>Cancel</button>
              </div>
            </div>
          </div>
        )}

        <div style={card}>
          <div style={{ ...head, display: 'flex', alignItems: 'center', gap: 8 }}><CreditCard size={15} /> Plans</div>
          <div style={{ ...body, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {billing && !billing.paymentsEnabled && (
              <div style={{ color: AMBER, fontWeight: 600 }}>Online payment is not set up yet. Contact support to renew.</div>
            )}
            {plans === null && <div style={{ color: 'var(--text-muted)' }}>Loading plans…</div>}
            {plans?.length === 0 && !error && <div style={{ color: 'var(--text-muted)' }}>No plans are on sale yet. Contact support to renew.</div>}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12 }}>
              {plans?.map((p) => {
                const current = billing?.plan.id === p.id
                const tooSmall = billing && (
                  billing.usage.seats > p.seatLimit || billing.usage.devices > p.deviceLimit
                  || (p.studentLimit !== null && billing.usage.students > p.studentLimit))
                return (
                  <div key={p.id} style={{ border: `1.5px solid ${current ? 'var(--gold)' : 'var(--border)'}`, borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                      <span style={{ fontFamily: 'var(--font-heading)', fontSize: 17, fontWeight: 700, color: 'var(--navy)' }}>{p.name}</span>
                      {current && <span style={{ fontSize: 11, fontWeight: 700, color: AMBER }}>CURRENT</span>}
                    </div>
                    <div>
                      <span style={{ fontSize: 20, fontWeight: 800, color: 'var(--navy)' }}>{formatMoney(p.priceMinor, p.currency)}</span>
                      <span style={{ color: 'var(--text-muted)' }}> per {INTERVAL_LABEL[p.billingInterval]}</span>
                    </div>
                    <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                      <li>{limitText(p.seatLimit, 'staff logins')}</li>
                      <li>{limitText(p.deviceLimit, 'computers')}</li>
                      <li>{limitText(p.studentLimit, 'active students')}</li>
                      <li>Parents free</li>
                    </ul>
                    {tooSmall && (
                      <div style={{ fontSize: 12, color: AMBER }}>
                        You are using more than this plan allows. Nothing is removed, but you cannot add more until you are within it.
                      </div>
                    )}
                    <button
                      onClick={() => pay(p)}
                      disabled={busy !== '' || paying !== null || !billing?.paymentsEnabled}
                      style={{ ...btn, marginTop: 'auto', opacity: busy !== '' || paying !== null || !billing?.paymentsEnabled ? 0.6 : 1 }}
                    >
                      {busy === p.id ? 'Opening Paystack…' : `${current && !billing?.plan.isTrial ? 'Renew' : 'Pay'} ${formatMoney(p.priceMinor, p.currency)}`}
                    </button>
                  </div>
                )
              })}
            </div>
            {plans && plans.length > 0 && (
              <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.6 }}>
                Each payment covers one period. Paying before the current period or trial ends adds the new period after it,
                so no days are lost. Choosing a different plan changes your limits as soon as it is paid.
              </div>
            )}
          </div>
        </div>

        <div style={card}>
          <div style={head}>Payments</div>
          {payments.length === 0
            ? <div style={{ ...body, color: 'var(--text-muted)' }}>No payments yet.</div>
            : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--font-body)', fontSize: 13 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      {['Date', 'Plan', 'Amount', 'Paid by', 'Covers', 'Status'].map((h) => <th key={h} style={{ padding: '10px 20px', fontWeight: 600 }}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((p) => {
                      const [text, tone] = PAYMENT_STATUS[p.status]
                      return (
                        <tr key={p.id} style={{ borderTop: '1px solid var(--border-soft)' }}>
                          <td style={{ padding: '10px 20px' }}>{formatDate(p.paidAt ?? p.createdAt)}</td>
                          <td style={{ padding: '10px 20px' }}>{p.planName}</td>
                          <td style={{ padding: '10px 20px', fontWeight: 600 }}>{formatMoney(p.amountMinor, p.currency)}</td>
                          <td style={{ padding: '10px 20px' }}>{p.channel ? CHANNEL_LABEL[p.channel] ?? p.channel : '—'}</td>
                          <td style={{ padding: '10px 20px' }}>{p.periodStart ? `${formatDate(p.periodStart)} – ${formatDate(p.periodEnd)}` : '—'}</td>
                          <td style={{ padding: '10px 20px', fontWeight: 600, color: tone }}>{text}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </div>
    </div>
  )
}
