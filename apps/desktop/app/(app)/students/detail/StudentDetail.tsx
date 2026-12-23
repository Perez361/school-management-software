'use client'
import { useState, useEffect } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft, Edit, FileText, ArrowRightLeft, CheckCircle2 } from 'lucide-react'
import { CediReceipt } from '@/components/CediIcons'
import { api, Student, Result, Payment, Class, Invoice } from '@/lib/api'
import { toTitleCase, errorMessage } from '@/lib/utils'
import { formatAmount, formatDate, formatMoney, titleCase } from '@/lib/format'
import { useAuth } from '@/lib/auth-context'

const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash', mobile_money: 'Mobile money', bank_transfer: 'Bank transfer', cheque: 'Cheque', card: 'Card', other: 'Other',
}

export default function StudentDetail() {
  const searchParams = useSearchParams()
  const id = searchParams.get('id') ?? ''
  const studentId = id
  const { can } = useAuth()

  const [student, setStudent] = useState<Student | null>(null)
  const [results, setResults] = useState<Result[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [invoices, setInvoices] = useState<Invoice[]>([])
  /** What could not be loaded, and why: offline, a pupil never opened on this computer is only known from the class list. */
  const [missing, setMissing] = useState<{ student?: string; results?: string; payments?: string; fees?: string }>({})
  const [loading, setLoading] = useState(true)
  const [classes, setClasses] = useState<Class[]>([])
  const [transferring, setTransferring] = useState(false)
  const [newClassId, setNewClassId] = useState('')
  const [transferSaving, setTransferSaving] = useState(false)
  const [transferDone, setTransferDone] = useState(false)
  const [transferError, setTransferError] = useState('')

  useEffect(() => {
    if (!studentId) return
    const canSeeResults = can('results')
    const canSeeFees = can('billing')
    const why: typeof missing = {}
    const or = <T, E>(part: keyof typeof why | null, load: Promise<T>, empty: E) =>
      load.catch((e: unknown) => { if (part) why[part] = errorMessage(e); return empty })
    Promise.all([
      or('student', api.getStudent(studentId), null),
      canSeeResults ? or('results', api.getResults({ studentId, allTerms: true }), []) : [],
      canSeeFees ? or('payments', api.getPayments({ studentId }), []) : [],
      canSeeFees ? or('fees', api.getInvoices({ studentId, allTerms: true }), []) : [],
      or(null, api.getClasses(), []),
    ]).then(([s, r, p, inv, cls]) => {
      setStudent(s)
      setResults(r)
      setPayments(p)
      setInvoices(inv)
      setClasses(cls)
      setMissing(why)
      setLoading(false)
    })
  }, [studentId, can])

  async function handleTransfer() {
    if (!newClassId || !student) return
    setTransferSaving(true); setTransferError('')
    try {
      const updated = await api.updateStudent(student, { classId: newClassId })
      setStudent(updated)
      setTransferDone(true)
      setTransferring(false)
      setTimeout(() => setTransferDone(false), 3000)
    } catch (e: unknown) {
      // Keep the panel open so the problem can be fixed and tried again.
      setTransferError(errorMessage(e))
    } finally {
      setTransferSaving(false)
    }
  }

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', fontFamily: 'var(--font-body)', color: 'var(--text-muted)' }}>
      Loading…
    </div>
  )

  if (!student) return (
    <div style={{ padding: 40, fontFamily: 'var(--font-body)' }}>{missing.student ?? 'Student not found.'}</div>
  )

  // Newest term first (the API returns them in that order).
  const groupedResults: Record<string, Result[]> = {}
  for (const r of results) {
    const key = `${r.termName} · ${r.academicYearName}`
    if (!groupedResults[key]) groupedResults[key] = []
    groupedResults[key].push(r)
  }

  const totalBilled = invoices.reduce((s, i) => s + i.totalMinor, 0)
  const totalPaid = invoices.reduce((s, i) => s + i.paidMinor, 0)
  const totalBalance = invoices.reduce((s, i) => s + Math.max(i.balanceMinor, 0), 0)

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
          <Link href="/students" style={{ width: 34, height: 34, borderRadius: 9, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)', textDecoration: 'none', flexShrink: 0 }}>
            <ArrowLeft size={16} />
          </Link>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
              <div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} />
              <span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Students</span>
            </div>
            <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,4vw,24px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{toTitleCase(student.name)}</h1>
            <div style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{student.studentNo}</div>
          </div>
        </div>
        <Link href={`/students/edit?id=${student.id}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 20px', background: 'var(--surface)', color: 'var(--navy)', border: '1px solid var(--border)', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap', flexShrink: 0 }}>
          <Edit size={15} /> Edit Student
        </Link>
      </div>

      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 16, alignItems: 'start' }}>
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', alignSelf: 'start' }}>
          <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', borderBottom: '1px solid var(--border-soft)' }}>
            <div style={{ width: 64, height: 64, borderRadius: 16, background: 'var(--gold-pale)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 700, color: 'var(--navy)', marginBottom: 12 }}>
              {toTitleCase(student.name).split(' ').map(n => n[0]).join('').slice(0, 2)}
            </div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700, color: 'var(--navy)', marginBottom: 6 }}>{toTitleCase(student.name)}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <span style={{ background: 'rgba(139,26,26,0.07)', color: 'var(--navy)', fontSize: 11, fontWeight: 600, padding: '3px 10px', borderRadius: 20 }}>
                {transferDone ? <span style={{ color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: 4 }}><CheckCircle2 size={12} /> Transferred</span> : student.className}
              </span>
              {!transferring && (
                <button onClick={() => { setTransferring(true); setNewClassId(student.classId) }} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 9px', borderRadius: 20, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)', fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                  <ArrowRightLeft size={10} /> Transfer
                </button>
              )}
            </div>
            {transferring && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
                <select value={newClassId} onChange={e => setNewClassId(e.target.value)} style={{ padding: '5px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface-2)', fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-primary)', outline: 'none' }}>
                  <option value="">Select class</option>
                  {classes.filter(c => c.id !== student.classId).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <button onClick={handleTransfer} disabled={!newClassId || transferSaving} style={{ padding: '5px 12px', borderRadius: 8, border: 'none', background: 'var(--navy)', color: 'var(--gold-pale)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: !newClassId || transferSaving ? 'not-allowed' : 'pointer' }}>
                  {transferSaving ? '…' : 'Confirm'}
                </button>
                <button onClick={() => { setTransferring(false); setTransferError('') }} style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)', fontFamily: 'var(--font-body)', fontSize: 12, cursor: 'pointer' }}>Cancel</button>
                {transferError && (
                  <div role="alert" style={{ flexBasis: '100%', textAlign: 'center', fontFamily: 'var(--font-body)', fontSize: 12, color: '#b91c1c' }}>{transferError}</div>
                )}
              </div>
            )}
          </div>
          <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {([
              ['Student ID', student.studentNo],
              ['Gender', titleCase(student.gender)],
              ['Date of Birth', formatDate(student.dateOfBirth)],
              ['Phone', student.phone || '—'],
              ['Address', student.address || '—'],
            ] as [string, string][]).map(([label, value]) => (
              <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                <span style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>{label}</span>
                <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--navy)', textAlign: 'right' }}>{value}</span>
              </div>
            ))}
          </div>
          {student.parentName && (
            <div style={{ padding: '16px 20px', borderTop: '1px solid var(--border-soft)' }}>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8 }}>Parent / Guardian</div>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>{toTitleCase(student.parentName)}</div>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{student.parentPhone}</div>
              {student.parentEmail && <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>{student.parentEmail}</div>}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 12 }}>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px' }}>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Total Billed</div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{missing.fees ? '—' : formatMoney(totalBilled)}</div>
            </div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '3px solid #16a34a', borderRadius: 12, padding: '16px 18px' }}>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#15803d', marginBottom: 4 }}>Total Paid</div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{missing.fees ? '—' : formatMoney(totalPaid)}</div>
            </div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '3px solid #dc2626', borderRadius: 12, padding: '16px 18px' }}>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#b91c1c', marginBottom: 4 }}>Outstanding</div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{missing.fees ? '—' : formatMoney(totalBalance)}</div>
            </div>
          </div>

          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <FileText size={15} color="var(--gold)" />
              <span style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>Academic Results</span>
            </div>
            {Object.keys(groupedResults).length === 0 ? (
              <div style={{ padding: '40px 20px', textAlign: 'center', fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-muted)' }}>{missing.results ?? 'No results recorded yet.'}</div>
            ) : Object.entries(groupedResults).map(([termYear, termResults]) => (
              <div key={termYear} style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-soft)' }}>
                <div style={{ fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, color: 'var(--navy)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 10 }}>{termYear}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {termResults.map(r => {
                    const grade = r.grade
                    const gradeColors: Record<string, string> = { A: '#15803d', B: '#C9A84C', C: '#8B1A1A', D: '#b45309', E: '#c2410c', F: '#b91c1c' }
                    return (
                      <div key={r.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--navy)' }}>{r.subjectName}</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <span style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>CA: {r.ca} | Exam: {r.exam}</span>
                          <span style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)', width: 32, textAlign: 'right' }}>{r.total}</span>
                          <span style={{ background: `${gradeColors[grade]}15`, color: gradeColors[grade], fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 20, width: 28, textAlign: 'center' }}>{grade}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>

          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <CediReceipt size={15} color="#15803d" />
              <span style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>Payment History</span>
            </div>
            {payments.length === 0 ? (
              <div style={{ padding: '40px 20px', textAlign: 'center', fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-muted)' }}>{missing.payments ?? 'No payments recorded yet.'}</div>
            ) : payments.map((p, i) => (
              <div key={p.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 20px', borderBottom: i < payments.length - 1 ? '1px solid var(--border-soft)' : 'none' }}>
                <div>
                  <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>{p.receiptNo ?? 'Payment'} · {METHOD_LABELS[p.method] ?? p.method}</div>
                  <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>{formatDate(p.paidAt)}{p.invoiceNo ? ` · ${p.invoiceNo}` : ''}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: p.status === 'reversed' ? 'var(--text-muted)' : '#15803d', textDecoration: p.status === 'reversed' ? 'line-through' : 'none' }}>GH₵ {formatAmount(p.amountMinor)}</div>
                  {p.status === 'reversed' && <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#b91c1c', fontWeight: 500 }}>Reversed</div>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
