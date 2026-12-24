'use client'
// Payments that may be the same money entered twice, on two computers say.
// Each stays here until someone settles it. Shows nothing when there are none.
import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { api, type DuplicatePayment } from '@/lib/api'
import { describePayment } from '@/lib/duplicates'
import { useLoad } from '@/lib/use-load'
import { errorMessage } from '@/lib/utils'

const text: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }
const btn: React.CSSProperties = { padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }

export default function DuplicatePaymentsPanel({ onSettled }: { onSettled: () => void }) {
  const [rows, setRows] = useState<DuplicatePayment[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const { reload } = useLoad(async () => setRows(await api.getDuplicatePayments()), [], { live: true })

  async function settle({ payment, studentName }: DuplicatePayment, same: boolean) {
    if (same && !confirm(`Reverse ${payment.receiptNo ?? 'the second payment'} for ${studentName}? Only the first payment will count.`)) return
    setBusy(payment.id); setError('')
    try {
      if (same) await api.reversePayment(payment.id, 'The same money was entered twice')
      else await api.markNotDuplicate(payment.id)
      onSettled()
    } catch (e: unknown) { setError(errorMessage(e)) }
    // Someone else may have settled it: show what is left either way.
    await reload().catch(() => {})
    setBusy('')
  }

  if (rows.length === 0 && !error) return null
  return (
    <section aria-label="Possible duplicate payments" style={{ background: 'var(--surface)', border: '1px solid #fcd34d', borderRadius: 14, padding: '14px 18px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <AlertTriangle size={16} color="#b45309" />
        <div style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>Possible duplicate payments ({rows.length})</div>
      </div>
      <div style={text}>The same amount was recorded twice for the same pupil on the same day. Both count until you say which it is.</div>
      {error && <div role="alert" style={{ ...text, color: '#b91c1c', marginTop: 8 }}>{error}</div>}
      {rows.map((d) => (
        <div key={d.payment.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderTop: '1px solid var(--border-soft)', marginTop: 10, paddingTop: 10 }}>
          <div style={text}>
            <div style={{ fontWeight: 700, color: 'var(--navy)' }}>{d.studentName} ({d.studentNo})</div>
            <div>First: {describePayment(d.other)}</div>
            <div>Second: {describePayment(d.payment)}</div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => settle(d, false)} disabled={busy !== ''} style={btn}>Two different payments</button>
            <button type="button" onClick={() => settle(d, true)} disabled={busy !== ''} style={{ ...btn, color: '#b91c1c' }}>Same money: reverse the second</button>
          </div>
        </div>
      ))}
    </section>
  )
}
