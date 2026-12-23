'use client'
// The daily check of online fee payments against Paystack's records: what it
// matched, what it fixed by itself, and anything a person should look at.
import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react'
import { api, type FeeReconciliation } from '@/lib/api'
import { formatDate } from '@/lib/format'

const text: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }

export default function PaymentCheckPanel() {
  const [runs, setRuns] = useState<FeeReconciliation[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => api.getReconciliations().then(setRuns).catch(() => setRuns([])), [])
  useEffect(() => { void load() }, [load])

  async function checkNow() {
    setBusy(true); setError('')
    try { await api.runReconciliation(); await load() }
    catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }

  // Nothing to show for a school that has never taken an online payment.
  if (!runs || (runs.length === 0 && !error)) return null
  const last = runs[0]
  const problems = last?.problems ?? []

  return (
    <div style={{ background: 'var(--surface)', border: `1px solid ${problems.length ? '#fecaca' : 'var(--border)'}`, borderRadius: 14, padding: '14px 18px', marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {problems.length ? <AlertCircle size={16} color="#b91c1c" /> : <CheckCircle2 size={16} color="#15803d" />}
          <div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>Online payments check</div>
            {last && (
              <div style={text}>
                {formatDate(last.day)}: {last.checked} checked with Paystack, {last.matched} matched
                {last.fixed ? `, ${last.fixed} recorded that had been missed` : ''}
                {problems.length ? `, ${problems.length} to look at` : ' — all in order'}
              </div>
            )}
          </div>
        </div>
        <button type="button" onClick={checkNow} disabled={busy} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}>
          <RefreshCw size={13} /> {busy ? 'Checking…' : 'Check yesterday again'}
        </button>
      </div>
      {error && <div style={{ ...text, color: '#b91c1c', marginTop: 8 }}>{error}</div>}
      {problems.length > 0 && (
        <ul style={{ margin: '10px 0 0', paddingLeft: 18, ...text }}>
          {problems.map((p) => <li key={p.reference}><strong>{p.reference}</strong>: {p.detail}</li>)}
        </ul>
      )}
    </div>
  )
}
