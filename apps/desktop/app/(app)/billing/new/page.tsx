'use client'
// Record a payment at the school. Picks the student's invoice for the term and
// records the payment against it. If the student hasn't been billed for the
// term yet, the charge is created here as a new invoice (the old quick flow).
import { useRouter, useSearchParams } from 'next/navigation'
import { useState, useEffect } from 'react'
import Link from 'next/link'
import { ArrowLeft, Save } from 'lucide-react'
import { leftMark } from '@sms/shared/people'
import { CediReceipt } from '@/components/CediIcons'
import { api, Class, Invoice, PaymentMethod, RecordedPayment, Student } from '@/lib/api'
import { describePayment, onlyDuplicate } from '@/lib/duplicates'
import { ApiError } from '@/lib/http'
import { possibleDuplicateIn } from '@/lib/offline/describe'
import { TermSelect, useSelectedTerm } from '@/lib/terms'
import { formatAmount, toMinor } from '@/lib/format'

const inp: React.CSSProperties = { width: '100%', padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box' }
const lbl = (t: string, req = false) => <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>{t}{req && <span style={{ color: '#b91c1c', marginLeft: 2 }}>*</span>}</label>
const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', marginBottom: 16 }
const cardHead: React.CSSProperties = { padding: '14px 22px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'var(--font-heading)', fontSize: 13, fontWeight: 700, color: 'var(--navy)' }
const grid: React.CSSProperties = { padding: '22px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 14 }

const FEE_TYPES = ['Tuition', 'PTA Levy', 'Uniform', 'Books & Supplies', 'Exam Fees', 'Feeding', 'Other']
const METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'mobile_money', label: 'Mobile money' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
]

export default function NewPaymentPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [classes, setClasses] = useState<Class[]>([])
  const [students, setStudents] = useState<Student[]>([])
  const [classId, setClassId] = useState('')
  const [studentId, setStudentId] = useState(searchParams.get('studentId') ?? '')
  const [termId, setTermId] = useSelectedTerm()
  const [loadedInvoices, setInvoices] = useState<Invoice[]>([])
  const openedFor = searchParams.get('invoiceId') ?? ''
  const [invoiceId, setInvoiceId] = useState(openedFor)
  const [newCharge, setNewCharge] = useState(false)
  const [feeType, setFeeType] = useState('Tuition')
  const [chargeAmount, setChargeAmount] = useState('')
  const [paid, setPaid] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [notes, setNotes] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // A payment already recorded that this one may repeat: the person is asked. `different` are those they said are other money.
  const [asking, setAsking] = useState<{ about: RecordedPayment; studentId: string; different: string[]; newBill: boolean } | null>(null)

  useEffect(() => { api.getClasses().then(setClasses).catch(() => {}) }, [])
  useEffect(() => {
    // Those who left can still pay what they owe; they come last.
    api.getStudents({ status: 'all', ...(classId ? { classId } : {}) })
      .then((all) => setStudents([...all.filter((s) => !leftMark(s.status)), ...all.filter((s) => leftMark(s.status))])).catch(() => {})
  }, [classId])

  // The student's invoices for the term, newest balance first.
  useEffect(() => {
    if (!studentId || !termId) return
    let left = false
    const load = async () => {
      let rows: Invoice[] = []
      let known = true
      try { rows = await api.getInvoices({ studentId, termId }) } catch { known = false }
      // Offline, the list kept here may be older than the bill this form was opened for.
      if (openedFor && !rows.some((r) => r.id === openedFor)) {
        const bill = await api.getInvoice(openedFor).catch(() => null)
        if (bill?.status === 'issued' && bill.studentId === studentId && bill.termId === termId) rows = [...rows, bill]
      }
      if (left) return
      setInvoices(rows)
      const owing = rows.find((r) => r.balanceMinor > 0)
      setInvoiceId((current) => (rows.some((r) => r.id === current) ? current : owing?.id ?? ''))
      setNewCharge(known && rows.length === 0)
    }
    void load()
    // Another pupil or term was chosen: these bills must not show under that one.
    return () => { left = true; setInvoices([]) }
  }, [studentId, termId, openedFor])
  const invoices = studentId && termId ? loadedInvoices : []

  const invoice = invoices.find((i) => i.id === invoiceId)
  const paidMinor = paid.trim() === '' ? 0 : toMinor(paid)
  const chargeMinor = toMinor(chargeAmount)
  const owedMinor = newCharge ? (chargeMinor ?? 0) : (invoice?.balanceMinor ?? 0)
  const balanceAfter = Math.max(0, owedMinor - (paidMinor ?? 0))
  const isFullyPaid = owedMinor > 0 && balanceAfter === 0

  // The question is about that pupil and amount only.
  const question = asking && asking.studentId === studentId && asking.about.amountMinor === paidMinor ? asking : null

  async function save(different: string[] = []) {
    setError('')
    setAsking(null)
    if (!studentId) { setError('Choose a student.'); return }
    if (paidMinor === null) { setError('Enter the amount paid, e.g. 500.00'); return }
    if (newCharge && (chargeMinor === null || chargeMinor === 0)) { setError('Enter the amount being charged, e.g. 1500.00'); return }
    if (!newCharge && !invoice) { setError('Choose the invoice this payment is for, or add a new charge.'); return }
    if (paidMinor > owedMinor) { setError(`That is more than the GH₵ ${formatAmount(owedMinor)} owed.`); return }
    setLoading(true)
    let newBill = question?.newBill ?? false
    try {
      let targetInvoiceId = invoice?.id
      if (newCharge) {
        const created = await api.createInvoice({
          studentId, termId: termId || undefined,
          lines: [{ description: feeType, amountMinor: chargeMinor! }],
        })
        targetInvoiceId = created.id
        newBill = true
        // It is an existing bill now: if the payment is refused, trying again must not bill twice.
        setInvoices((rows) => [...rows, created])
        setInvoiceId(created.id)
        setNewCharge(false)
      }
      if (paidMinor > 0) {
        await api.recordPayment({ studentId, invoiceId: targetInvoiceId, amountMinor: paidMinor, method, notes: notes.trim() || null, ...(different.length ? { notDuplicateOf: different } : {}) })
      }
      router.push(`/billing/invoice?id=${targetInvoiceId}`)
    } catch (err: unknown) {
      const other = err instanceof ApiError ? possibleDuplicateIn(err) : null
      if (other && onlyDuplicate(err as ApiError)) setAsking({ about: other, studentId, different, newBill })
      else {
        setError((err instanceof Error ? err.message : String(err))
          + (other ? `. It may be the same money as a payment already recorded: ${describePayment(other)}.` : ''))
      }
    } finally { setLoading(false) }
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Link href="/billing" style={{ width: 34, height: 34, borderRadius: 9, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)', textDecoration: 'none', flexShrink: 0 }}><ArrowLeft size={16} /></Link>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
              <div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} />
              <span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Billing</span>
            </div>
            <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,4vw,24px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Record Payment</h1>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(22,163,74,0.07)', border: '1px solid rgba(22,163,74,0.15)', borderRadius: 9, padding: '8px 14px', flexShrink: 0 }}>
          <CediReceipt size={14} color="#15803d" />
          <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: '#15803d', fontWeight: 600 }}>A receipt is issued on saving</span>
        </div>
      </div>

      <div style={{ padding: 'clamp(12px,3vw,28px) clamp(16px,4vw,32px)', maxWidth: 680 }}>
        <form onSubmit={e => { e.preventDefault(); void save() }}>
          {error && <div style={{ marginBottom: 16, padding: '12px 16px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', fontFamily: 'var(--font-body)', fontSize: 13, color: '#b91c1c' }}>{error}</div>}

          <div style={card}>
            <div style={cardHead}>Select Student</div>
            <div style={grid}>
              <div>
                {lbl('Filter by Class')}
                <select style={{ ...inp, cursor: 'pointer' }} value={classId} onChange={e => setClassId(e.target.value)}>
                  <option value="">All classes</option>
                  {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                {lbl('Student', true)}
                <select style={{ ...inp, cursor: 'pointer' }} value={studentId} onChange={e => setStudentId(e.target.value)}>
                  <option value="">Select student</option>
                  {students.map(s => <option key={s.id} value={s.id}>{s.name} ({s.studentNo}){leftMark(s.status) ? ` · ${leftMark(s.status)!.toLowerCase()}` : ''}</option>)}
                </select>
              </div>
              <div>
                {lbl('Term', true)}
                <TermSelect value={termId} onChange={setTermId} style={{ ...inp, cursor: 'pointer' }} />
              </div>
            </div>
          </div>

          {studentId && (
            <div style={card}>
              <div style={{ ...cardHead, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>What is being paid</span>
                {invoices.length > 0 && (
                  <button type="button" onClick={() => setNewCharge(v => !v)} style={{ background: 'none', border: 'none', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline' }}>
                    {newCharge ? 'Pay an existing invoice' : '+ Add a new charge'}
                  </button>
                )}
              </div>
              {newCharge ? (
                <div style={grid}>
                  <div>
                    {lbl('Fee Type', true)}
                    <select value={feeType} onChange={e => setFeeType(e.target.value)} style={{ ...inp, cursor: 'pointer' }}>
                      {FEE_TYPES.map(f => <option key={f}>{f}</option>)}
                    </select>
                  </div>
                  <div>
                    {lbl('Amount Charged (GH₵)', true)}
                    <input value={chargeAmount} onChange={e => setChargeAmount(e.target.value)} inputMode="decimal" placeholder="e.g. 1500.00" style={inp} />
                  </div>
                </div>
              ) : (
                <div style={{ padding: '16px 22px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {invoices.map(i => (
                    <label key={i.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 12px', borderRadius: 9, border: `1.5px solid ${i.id === invoiceId ? 'var(--navy)' : 'var(--border)'}`, cursor: i.balanceMinor > 0 ? 'pointer' : 'default', opacity: i.balanceMinor > 0 ? 1 : 0.6, fontFamily: 'var(--font-body)', fontSize: 13 }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input type="radio" name="invoice" checked={i.id === invoiceId} disabled={i.balanceMinor <= 0} onChange={() => setInvoiceId(i.id)} />
                        <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{i.invoiceNo}</span>
                        <span style={{ color: 'var(--text-muted)' }}>billed GH₵ {formatAmount(i.totalMinor)}</span>
                      </span>
                      <span style={{ fontWeight: 700, color: i.balanceMinor > 0 ? '#b91c1c' : '#15803d' }}>
                        {i.balanceMinor > 0 ? `owes GH₵ ${formatAmount(i.balanceMinor)}` : 'paid'}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={card}>
            <div style={cardHead}>Payment</div>
            <div style={grid}>
              <div>
                {lbl('Amount Paid Now (GH₵)')}
                <input value={paid} onChange={e => setPaid(e.target.value)} inputMode="decimal" placeholder="e.g. 500.00" style={inp} />
              </div>
              <div>
                {lbl('Method', true)}
                <select value={method} onChange={e => setMethod(e.target.value as PaymentMethod)} style={{ ...inp, cursor: 'pointer' }}>
                  {METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                {lbl('Note')}
                <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional, e.g. paid by mother" style={inp} />
              </div>
            </div>
          </div>

          <div style={{ borderRadius: 12, padding: '16px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, background: isFullyPaid ? 'rgba(22,163,74,0.07)' : 'rgba(217,119,6,0.07)', border: `1px solid ${isFullyPaid ? 'rgba(22,163,74,0.2)' : 'rgba(217,119,6,0.2)'}` }}>
            <div>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 700, color: isFullyPaid ? '#15803d' : '#b45309', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 2 }}>Balance after this payment</div>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: isFullyPaid ? '#15803d' : '#b45309' }}>{isFullyPaid ? 'Fully paid — no balance remaining' : `GH₵ ${formatAmount(paidMinor ?? 0)} of GH₵ ${formatAmount(owedMinor)} owed`}</div>
            </div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 24, fontWeight: 700, color: isFullyPaid ? '#15803d' : '#b45309' }}>GH₵ {formatAmount(balanceAfter)}</div>
          </div>

          {question && (
            <div role="alertdialog" aria-labelledby="same-money" aria-describedby="same-money-why" style={{ borderRadius: 12, padding: '16px 20px', marginBottom: 20, background: '#fffbeb', border: '1px solid #fcd34d', fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.6 }}>
              <div id="same-money" style={{ fontFamily: 'var(--font-heading)', fontSize: 15, fontWeight: 700, color: 'var(--navy)' }}>Is this the same money?</div>
              <div id="same-money-why">
                This pupil already has a payment of {describePayment(question.about)}{question.about.invoiceNo ? `, on bill ${question.about.invoiceNo}` : ''}. Nothing more has been recorded yet.
                {question.newBill && ' The new bill was created: if it isn’t needed either, cancel it on the next screen.'}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                <button type="button" autoFocus disabled={loading} onClick={() => router.push(!question.newBill && question.about.invoiceId ? `/billing/invoice?id=${question.about.invoiceId}` : invoice ? `/billing/invoice?id=${invoice.id}` : '/billing')} style={{ padding: '9px 16px', borderRadius: 9, border: 'none', background: 'var(--navy)', color: 'var(--gold-pale)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Yes, don’t record it again</button>
                <button type="button" disabled={loading} onClick={() => void save([...question.different, question.about.id])} style={{ padding: '9px 16px', borderRadius: 9, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>No, it is another payment: record it</button>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10 }}>
            <button type="submit" disabled={loading} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 22px', background: loading ? 'var(--surface-2)' : 'var(--navy)', color: loading ? 'var(--text-muted)' : 'var(--gold-pale)', border: loading ? '1px solid var(--border)' : 'none', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer' }}>
              <Save size={15} /> {loading ? 'Saving…' : newCharge && !paidMinor ? 'Save Charge' : 'Record Payment'}
            </button>
            <Link href="/billing" style={{ display: 'inline-flex', alignItems: 'center', padding: '10px 20px', background: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border)', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, textDecoration: 'none' }}>Cancel</Link>
          </div>
        </form>
      </div>
    </div>
  )
}
