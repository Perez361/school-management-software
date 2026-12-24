'use client'
import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft, Edit, FileText } from 'lucide-react'
import { feeAccount } from '@sms/shared/fees'
import { CediReceipt, CediSign } from '@/components/CediIcons'
import { PayWithCredit } from '@/components/Credit'
import { GiveBack, WhereItWent } from '@/components/GiveBack'
import ReversePayment from '@/components/ReversePayment'
import { api, Student, Result, Payment, Class, Invoice } from '@/lib/api'
import { tidyName, errorMessage } from '@/lib/utils'
import { formatAmount, formatDate, formatMoney, METHOD_LABELS, titleCase } from '@/lib/format'
import { useAuth } from '@/lib/auth-context'
import { useLoad } from '@/lib/use-load'
import { Enrolment } from './Enrolment'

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
  const [undoError, setUndoError] = useState('')
  const [classes, setClasses] = useState<Class[]>([])

  const { loading, reload } = useLoad(async () => {
    if (!studentId) return
    const canSeeResults = can('results')
    const canSeeFees = can('billing')
    const why: typeof missing = {}
    const or = <T, E>(part: keyof typeof why | null, load: Promise<T>, empty: E) =>
      load.catch((e: unknown) => { if (part) why[part] = errorMessage(e); return empty })
    const [s, r, p, inv, cls] = await Promise.all([
      or('student', api.getStudent(studentId), null),
      canSeeResults ? or('results', api.getResults({ studentId, allTerms: true }), []) : [],
      canSeeFees ? or('payments', api.getPayments({ studentId }), []) : [],
      canSeeFees ? or('fees', api.getInvoices({ studentId, allTerms: true }), []) : [],
      or(null, api.getClasses(), []),
    ])
    setStudent(s)
    setResults(r)
    setPayments(p)
    setInvoices(inv)
    setClasses(cls)
    setMissing(why)
  }, [studentId, can])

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

  // Over every term. Without the payments, credit on no bill is not known.
  const fees = feeAccount(invoices, payments)
  const allKnown = !missing.fees && !missing.payments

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
            <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,4vw,24px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tidyName(student.name)}</h1>
            <div style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{student.studentNo}</div>
          </div>
        </div>
        {can('students:write') && (
          <Link href={`/students/edit?id=${student.id}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 20px', background: 'var(--surface)', color: 'var(--navy)', border: '1px solid var(--border)', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap', flexShrink: 0 }}>
            <Edit size={15} /> Edit Student
          </Link>
        )}
      </div>

      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 16, alignItems: 'start' }}>
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', alignSelf: 'start' }}>
          <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', borderBottom: '1px solid var(--border-soft)' }}>
            <div style={{ width: 64, height: 64, borderRadius: 16, background: 'var(--gold-pale)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 700, color: 'var(--navy)', marginBottom: 12 }}>
              {tidyName(student.name).split(' ').map(n => n[0]).join('').slice(0, 2)}
            </div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700, color: 'var(--navy)', marginBottom: 6 }}>{tidyName(student.name)}</div>
            <Enrolment student={student} classes={classes} fees={can('billing') && allKnown ? fees : null} onChange={setStudent} />
          </div>
          <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {([
              ['Student ID', student.studentNo],
              ['Date Admitted', formatDate(student.admittedOn)],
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
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>{tidyName(student.parentName)}</div>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{student.parentPhone}</div>
              {student.parentEmail && <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>{student.parentEmail}</div>}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 12 }}>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px' }}>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Total Billed</div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{missing.fees ? '—' : formatMoney(fees.billedMinor)}</div>
            </div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '3px solid #16a34a', borderRadius: 12, padding: '16px 18px' }}>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#15803d', marginBottom: 4 }}>Total Paid</div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{allKnown ? formatMoney(fees.paidMinor) : '—'}</div>
            </div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '3px solid #dc2626', borderRadius: 12, padding: '16px 18px' }}>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#b91c1c', marginBottom: 4 }}>Outstanding</div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{missing.fees ? '—' : formatMoney(fees.owedMinor)}</div>
            </div>
            {allKnown && fees.creditMinor > 0 && (
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '3px solid #b45309', borderRadius: 12, padding: '16px 18px' }}>
                <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#b45309', marginBottom: 4 }}>Credit</div>
                <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{formatMoney(fees.creditMinor)}</div>
              </div>
            )}
          </div>

          {undoError && <div role="alert" style={{ padding: '12px 16px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', fontFamily: 'var(--font-body)', fontSize: 13, color: '#b91c1c' }}>{undoError}</div>}

          {allKnown && fees.creditMinor > 0 && (
            <section aria-label="Credit" style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
              <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <CediSign size={15} color="#b45309" />
                <span style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>Credit</span>
                <span style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>Money the bills didn’t need, kept until you use it on a bill or give it back</span>
              </div>
              {fees.credits.map(({ amountMinor, bill, payment }) => (
                <div key={`${bill?.id}-${payment?.id}`} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 20px', borderTop: '1px solid var(--border-soft)', fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--navy)' }}>
                  {bill
                    ? <span style={{ flex: 1, minWidth: 180 }}>Paid over on <Link href={`/billing/invoice?id=${bill.id}`} className="action-link">{bill.invoiceNo}</Link>{payment?.receiptNo && ` by ${payment.receiptNo}`}</span>
                    : <span style={{ flex: 1, minWidth: 180 }}>{payment?.receiptNo ?? 'Payment'} · {METHOD_LABELS[payment!.method] ?? payment!.method} · {formatDate(payment!.paidAt)}, not on any bill</span>}
                  <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <strong style={{ fontFamily: 'var(--font-heading)', whiteSpace: 'nowrap' }}>GH₵ {formatAmount(amountMinor)}</strong>
                    {payment && !bill && <ReversePayment payment={payment} onDone={reload} onError={setUndoError} />}
                  </span>
                  {payment && <GiveBack payment={payment} creditMinor={amountMinor} invoiceNo={bill?.invoiceNo} onDone={reload} />}
                </div>
              ))}
              {fees.owedMinor > 0 && (
                <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border-soft)' }}>
                  <PayWithCredit title="Use on a bill" creditMinor={fees.creditMinor} bills={invoices} onDone={reload} />
                </div>
              )}
            </section>
          )}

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
                  <WhereItWent payment={p} onDone={reload} onError={setUndoError} />
                </div>
                <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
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
