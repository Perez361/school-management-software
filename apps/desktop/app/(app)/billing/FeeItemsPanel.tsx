'use client'
// The term's fee items (Tuition, PTA, Feeding …) and billing a class from them.
import { useCallback, useEffect, useState } from 'react'
import { Plus, Trash2, FileStack } from 'lucide-react'
import { api, Class, FeeItem } from '@/lib/api'
import { formatAmount, toMinor } from '@/lib/format'

const inp: React.CSSProperties = { padding: '8px 11px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none', width: '100%', boxSizing: 'border-box' }
const btn: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 9, border: 'none', background: 'var(--navy)', color: 'var(--gold-pale)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }

export default function FeeItemsPanel({ termId, classes, onBilled }: { termId: string; classes: Class[]; onBilled: () => void }) {
  const [items, setItems] = useState<FeeItem[]>([])
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [classId, setClassId] = useState('')
  const [billClassId, setBillClassId] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(() => {
    if (termId) api.getFeeItems(termId).then(setItems).catch(() => {})
  }, [termId])
  useEffect(() => { load() }, [load])

  async function add(e: React.FormEvent) {
    e.preventDefault(); setError(''); setMessage('')
    const amountMinor = toMinor(amount)
    if (!name.trim() || amountMinor === null) { setError('Enter a fee name and an amount, e.g. Tuition 1500.00'); return }
    setBusy('add')
    try {
      await api.createFeeItem({ name: name.trim(), amountMinor, termId, classId: classId || null })
      setName(''); setAmount(''); setClassId(''); load()
    } catch (err: unknown) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setBusy('') }
  }

  async function remove(id: string) {
    setBusy(id)
    try { await api.deleteFeeItem(id); load() } finally { setBusy('') }
  }

  async function billStudents() {
    setError(''); setMessage('')
    const target = billClassId ? classes.find((c) => c.id === billClassId)?.name : 'every class'
    if (!confirm(`Create this term's invoices for ${target}? Students who already have an invoice for the term are skipped.`)) return
    setBusy('bill')
    try {
      const { created } = await api.generateInvoices({ termId, classId: billClassId || undefined })
      setMessage(created === 0 ? 'Everyone selected already has an invoice for this term.' : `Created ${created} invoice${created === 1 ? '' : 's'}.`)
      onBilled()
    } catch (err: unknown) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setBusy('') }
  }

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
      <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', gap: 10, background: 'var(--gold-pale)' }}>
        <FileStack size={14} color="var(--text-secondary)" />
        <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Fee items for this term</span>
      </div>
      <div style={{ padding: 'clamp(12px,2vw,16px) clamp(14px,3vw,22px)', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <div style={{ padding: '9px 13px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', fontFamily: 'var(--font-body)', fontSize: 12, color: '#b91c1c' }}>{error}</div>}
        {message && <div style={{ padding: '9px 13px', borderRadius: 8, background: '#f0fdf4', border: '1px solid #bbf7d0', fontFamily: 'var(--font-body)', fontSize: 12, color: '#15803d' }}>{message}</div>}

        {items.length === 0
          ? <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-muted)' }}>No fee items yet. Add the fees for this term, then bill students.</div>
          : items.map((f) => (
            <div key={f.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontFamily: 'var(--font-body)', fontSize: 13 }}>
              <span style={{ color: 'var(--navy)', fontWeight: 600 }}>{f.name} <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>· {f.className ?? 'All classes'}</span></span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: 'var(--navy)' }}>GH₵ {formatAmount(f.amountMinor)}</span>
                <button type="button" onClick={() => remove(f.id)} disabled={busy === f.id} title="Remove" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', padding: 4, display: 'flex' }}><Trash2 size={13} /></button>
              </span>
            </div>
          ))}

        <form onSubmit={add} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1.5fr auto', gap: 8, alignItems: 'end' }}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Fee, e.g. Tuition" style={inp} />
          <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount (GH₵)" inputMode="decimal" style={inp} />
          <select value={classId} onChange={(e) => setClassId(e.target.value)} style={{ ...inp, cursor: 'pointer' }}>
            <option value="">All classes</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button type="submit" disabled={busy !== ''} style={btn}><Plus size={13} /> Add</button>
        </form>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', paddingTop: 10, borderTop: '1px solid var(--border-soft)' }}>
          <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)' }}>Bill students from these fees:</span>
          <select value={billClassId} onChange={(e) => setBillClassId(e.target.value)} style={{ ...inp, width: 'auto', cursor: 'pointer' }}>
            <option value="">Every class</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button type="button" onClick={billStudents} disabled={busy !== '' || items.length === 0} style={{ ...btn, opacity: items.length === 0 ? 0.5 : 1 }}>
            {busy === 'bill' ? 'Billing…' : 'Bill students'}
          </button>
        </div>
      </div>
    </div>
  )
}
