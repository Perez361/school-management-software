'use client'
// Tells everyone when the school's subscription is about to end or has ended,
// and replaces the screen with a lock notice once the account is locked.
import Link from 'next/link'
import { Lock } from 'lucide-react'
import { useAuth } from '@/lib/auth-context'
import { daysUntil, type BillingSummary } from '@/lib/billing'
import { formatDate } from '@/lib/format'

/** Pages that can still be opened while the account is locked (the server allows what they need). */
const OPEN_WHEN_LOCKED = ['/subscription', '/sync', '/password']

/** Whether the lock screen covers this page. Paths may end in "/" (trailingSlash in next.config). */
export function coveredByLock(billing: BillingSummary | null, pathname: string): boolean {
  if (!billing) return false
  if (billing.access === 'suspended') return true
  return billing.access === 'locked' && !OPEN_WHEN_LOCKED.includes(pathname.replace(/\/+$/, ''))
}

const bar = (background: string, color: string): React.CSSProperties => ({
  position: 'sticky', top: 0, zIndex: 49, background, color, padding: '10px 18px',
  fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
})
const linkStyle: React.CSSProperties = { color: 'inherit', textDecoration: 'underline', fontWeight: 700 }

export function SubscriptionNotice({ billing }: { billing: BillingSummary | null }) {
  const { can } = useAuth()
  if (!billing) return null
  const admin = can('subscription')
  const days = daysUntil(billing.endsAt)
  const ends = formatDate(billing.endsAt)

  if (billing.access === 'read_only') {
    return (
      <div role="alert" style={bar('#7f1d1d', '#fef2f2')}>
        <span>
          The school’s subscription ended on {ends}. You can still look everything up, but changes are paused.
          The account locks on {formatDate(billing.lockedFrom)}.
        </span>
        {admin ? <Link href="/subscription" style={linkStyle}>Renew now</Link> : <span>Ask your administrator to renew.</span>}
      </div>
    )
  }
  if (billing.access === 'full' && days !== null && days <= 7) {
    const when = days <= 1 ? 'tomorrow' : `in ${days} days`
    return (
      <div role="status" style={bar('#fef3c7', '#78350f')}>
        <span>
          {billing.plan.isTrial ? `The free trial ends ${when} (${ends}).` : `The subscription ends ${when} (${ends}).`}
        </span>
        {admin
          ? <Link href="/subscription" style={linkStyle}>{billing.plan.isTrial ? 'Choose a plan' : 'Renew'}</Link>
          : <span>Your administrator can renew it.</span>}
      </div>
    )
  }
  return null
}

export function LockedScreen({ billing }: { billing: BillingSummary }) {
  const { can } = useAuth()
  const suspended = billing.access === 'suspended'
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--cream)', padding: 24 }}>
      <div style={{ maxWidth: 460, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 16, padding: '32px 28px', textAlign: 'center' }}>
        <div style={{ width: 56, height: 56, borderRadius: '50%', background: '#fef2f2', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
          <Lock size={24} color="#b91c1c" />
        </div>
        <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 700, color: 'var(--navy)', marginBottom: 10 }}>
          {suspended ? 'This school’s account is not active' : 'The school’s account is locked'}
        </h1>
        <p style={{ fontFamily: 'var(--font-body)', fontSize: 14, lineHeight: 1.6, color: 'var(--text-secondary)', marginBottom: 20 }}>
          {suspended
            ? 'Contact support to have it turned back on.'
            : <>The subscription ended on {formatDate(billing.endsAt)}. Nothing has been deleted: everything is back as soon as it is renewed.</>}
        </p>
        {!suspended && (can('subscription')
          ? <Link href="/subscription" style={{ display: 'inline-block', padding: '11px 22px', borderRadius: 10, background: 'var(--navy)', color: 'var(--gold-pale)', fontFamily: 'var(--font-body)', fontSize: 14, fontWeight: 700, textDecoration: 'none' }}>Renew the subscription</Link>
          : <p style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>Ask your administrator to renew it.</p>)}
      </div>
    </div>
  )
}
