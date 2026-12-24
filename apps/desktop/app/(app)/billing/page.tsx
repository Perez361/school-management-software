'use client'
import { useState, useEffect } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useRouter } from 'next/navigation'
import { Plus, AlertCircle, CheckCircle, TrendingUp, Filter, Search } from 'lucide-react'
import { CediReceipt } from '@/components/CediIcons'
import { addBills, collectionRate, owedOn, paidOver } from '@sms/shared/fees'
import { api, Invoice, Class } from '@/lib/api'
import { tidyName } from '@/lib/utils'
import { useAuth } from '@/lib/auth-context'
import { useLiveData } from '@/lib/live-data'
import { useLoad } from '@/lib/use-load'
import { TermSelect, useSelectedTerm } from '@/lib/terms'
import { formatAmount } from '@/lib/format'
import Pagination from '@/components/Pagination'
import FeeItemsPanel from './FeeItemsPanel'
import DuplicatePaymentsPanel from './DuplicatePaymentsPanel'
import PaymentCheckPanel from './PaymentCheckPanel'

const PAGE_SIZE = 20

export default function BillingPage() {
  const { can } = useAuth()
  const { bump } = useLiveData()
  const router = useRouter()
  useEffect(() => { if (!can('billing')) router.replace('/dashboard') }, [can, router])

  const searchParams = useSearchParams()

  const [classes, setClasses]   = useState<Class[]>([])
  /** Every bill of the term, in the class if one is chosen. */
  const [bills, setBills]       = useState<Invoice[]>([])
  const [showFees, setShowFees] = useState(false)

  const [classFilter,  setClassFilter]  = useState(searchParams.get('classId') ?? '')
  const [termId,       setTermId]       = useSelectedTerm()
  const [statusFilter, setStatusFilter] = useState(searchParams.get('status') ?? '')
  const [searchQuery,  setSearchQuery]  = useState('')
  const [page, setPage] = useState(1)

  const loaded = useLoad(async () => {
    if (!termId) return
    await Promise.allSettled([
      api.getClasses().then(setClasses),
      api.getInvoices({ termId, classId: classFilter || undefined }).then(setBills),
    ])
  }, [classFilter, termId], { live: true })
  // No term yet means the calendar is still loading.
  const loading = loaded.loading || !termId

  // Added up from the bills below, so the totals include payments still waiting to be sent, as the list does.
  const totals = addBills(bills)
  const rate = collectionRate(totals)
  const owing = bills.filter((b) => owedOn(b) > 0)
  const listed = statusFilter === 'owing' ? owing : statusFilter === 'paid' ? bills.filter((b) => owedOn(b) === 0) : bills
  const isFiltered = !!(classFilter || statusFilter || searchQuery)

  const searched = searchQuery.trim()
    ? listed.filter(p => p.studentName.toLowerCase().includes(searchQuery.toLowerCase()) || p.invoiceNo.toLowerCase().includes(searchQuery.toLowerCase()) || p.studentNo.toLowerCase().includes(searchQuery.toLowerCase()))
    : listed
  const totalPages = Math.ceil(searched.length / PAGE_SIZE)
  const paged = searched.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  const selStyle: React.CSSProperties = { padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none', width: '100%' }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>

      {/* Header */}
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
            <div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} />
            <span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Administration</span>
          </div>
          <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(20px,4vw,26px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Billing & Fees</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4, flexWrap: 'wrap' }}>
            <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)' }}>Track fee payments and outstanding balances</span>
            {isFiltered && <span style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#b45309', background: 'rgba(180,83,9,0.07)', padding: '2px 9px', borderRadius: 20, fontWeight: 600 }}>Filtered view</span>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => setShowFees(v => !v)} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 18px', background: 'var(--surface)', color: 'var(--navy)', border: '1px solid var(--border)', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>
            {showFees ? 'Hide fee items' : 'Fee items & billing'}
          </button>
          <Link href="/billing/new" style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 18px', background: 'var(--navy)', color: 'var(--gold-pale)', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap' }}>
            <Plus size={15} /> Record Payment
          </Link>
        </div>
      </div>

      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', display: 'flex', flexDirection: 'column', gap: 'clamp(10px,2vw,16px)' }}>

        <PaymentCheckPanel />
        <DuplicatePaymentsPanel onSettled={bump} />
        {showFees && termId && <FeeItemsPanel termId={termId} classes={classes} onBilled={bump} />}

        {/* Summary Cards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 'clamp(8px,2vw,12px)' }}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: 'clamp(14px,3vw,20px) clamp(14px,3vw,22px)' }}>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>Total Billed</div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,3vw,26px)', fontWeight: 700, color: 'var(--navy)' }}>GH₵ {formatAmount(totals.totalMinor)}</div>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{bills.length} invoice{bills.length !== 1 ? 's' : ''}</div>
          </div>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '3px solid #16a34a', borderRadius: 14, padding: 'clamp(14px,3vw,20px) clamp(14px,3vw,22px)' }}>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#15803d', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, marginBottom: 6 }}>Collected</div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,3vw,26px)', fontWeight: 700, color: 'var(--navy)' }}>GH₵ {formatAmount(totals.collectedMinor)}</div>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#15803d', marginTop: 4 }}>{bills.length - owing.length} fully paid{totals.overpaidMinor > 0 && ` · includes GH₵ ${formatAmount(totals.overpaidMinor)} paid over`}</div>
          </div>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '3px solid #dc2626', borderRadius: 14, padding: 'clamp(14px,3vw,20px) clamp(14px,3vw,22px)' }}>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#b91c1c', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, marginBottom: 6 }}>Outstanding</div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,3vw,26px)', fontWeight: 700, color: 'var(--navy)' }}>GH₵ {formatAmount(totals.outstandingMinor)}</div>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: '#b91c1c', marginTop: 4 }}>{owing.length} with balance</div>
          </div>
          <div style={{ background: 'linear-gradient(135deg,var(--navy) 0%,var(--navy-light) 100%)', border: '1px solid rgba(201,168,76,0.2)', borderRadius: 14, padding: 'clamp(14px,3vw,20px) clamp(14px,3vw,22px)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <TrendingUp size={14} color="var(--gold)" />
              <span style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--on-crimson-faint)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600 }}>Collection Rate</span>
            </div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,3vw,26px)', fontWeight: 700, color: 'var(--gold-light)' }}>{rate === null ? '—' : `${rate}%`}</div>
            <div style={{ marginTop: 8, height: 4, background: 'rgba(201,168,76,0.15)', borderRadius: 2, overflow: 'hidden' }}>
              <div style={{ width: `${rate ?? 0}%`, height: '100%', background: 'var(--gold)', borderRadius: 2 }} />
            </div>
          </div>
        </div>

        {/* Filters */}
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
          <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', gap: 10, background: 'var(--gold-pale)' }}>
            <Filter size={14} color="var(--text-secondary)" />
            <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Filter Records</span>
          </div>
          <div style={{ padding: 'clamp(12px,2vw,16px) clamp(14px,3vw,22px)' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10, alignItems: 'flex-end' }}>
              <div style={{ gridColumn: 'span 2' }}>
                <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Search</label>
                <div style={{ position: 'relative' }}>
                  <Search size={13} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
                  <input value={searchQuery} onChange={e => { setSearchQuery(e.target.value); setPage(1) }} placeholder="Student name, ID or invoice no…" style={{ ...selStyle, paddingLeft: 32 }} />
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Class</label>
                <select value={classFilter} onChange={e => { setClassFilter(e.target.value); setPage(1) }} style={selStyle}>
                  <option value="">All Classes</option>
                  {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Term</label>
                <TermSelect value={termId} onChange={id => { setTermId(id); setPage(1) }} style={selStyle} />
              </div>
              <div>
                <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Status</label>
                <select value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(1) }} style={selStyle}>
                  <option value="">All Status</option>
                  <option value="paid">Fully Paid</option>
                  <option value="owing">Has Balance</option>
                </select>
              </div>
              {isFiltered && (
                <div>
                  <button onClick={() => { setClassFilter(''); setStatusFilter(''); setSearchQuery(''); setPage(1) }} style={{ width: '100%', padding: '9px 14px', background: 'var(--surface)', color: 'var(--text-secondary)', border: '1px solid var(--border)', borderRadius: 9, fontFamily: 'var(--font-body)', fontSize: 13, cursor: 'pointer' }}>Clear All</button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Table */}
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
          <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', gap: 10, background: 'var(--gold-pale)' }}>
            <CediReceipt size={14} color="#15803d" />
            <div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>Invoices</div>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>{searched.length} record{searched.length !== 1 ? 's' : ''}{isFiltered ? ' (filtered)' : ' total'}</div>
            </div>
          </div>
          <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' } as React.CSSProperties}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--font-body)', minWidth: 560 }}>
              <thead>
                <tr style={{ background: 'var(--surface-2)', borderBottom: '1px solid var(--border)' }}>
                  {['Student', 'Class', 'Invoice', 'Term', 'Billed', 'Paid', 'Balance', 'Status'].map(h => (
                    <th key={h} style={{ padding: '10px 14px', textAlign: 'left', fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  [1,2,3,4].map(i => (
                    <tr key={i} style={{ borderBottom: '1px solid var(--border-soft)' }}>
                      {[160,70,90,60,70,70,70,60].map((w,j) => (
                        <td key={j} style={{ padding: '12px 14px' }}><div className="skeleton skeleton-text" style={{ width: w }} /></td>
                      ))}
                    </tr>
                  ))
                ) : searched.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', padding: '48px 20px' }}>
                      <CediReceipt size={24} color="var(--gold)" style={{ opacity: 0.4, display: 'block', margin: '0 auto 14px' }} />
                      <div style={{ fontFamily: 'var(--font-body)', fontSize: 14, fontWeight: 500, color: 'var(--navy)', marginBottom: 6 }}>{isFiltered ? 'No invoices match your filters' : 'No invoices for this term yet'}</div>
                      {!isFiltered && <Link href="/billing/new" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 18px', background: 'var(--navy)', color: 'var(--gold-pale)', borderRadius: 9, textDecoration: 'none', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600 }}><Plus size={13} /> Record a payment</Link>}
                    </td>
                  </tr>
                ) : paged.map((p, i) => (
                  <tr key={p.id} style={{ borderBottom: i < paged.length - 1 ? '1px solid var(--border-soft)' : 'none' }}>
                    <td style={{ padding: '11px 14px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <div style={{ width: 30, height: 30, borderRadius: '50%', background: 'var(--gold-pale)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, color: 'var(--navy)', flexShrink: 0 }}>
                          {tidyName(p.studentName).split(' ').map(n => n[0]).join('').slice(0, 2)}
                        </div>
                        <span style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)', whiteSpace: 'nowrap' }}>{tidyName(p.studentName)}</span>
                      </div>
                    </td>
                    <td style={{ padding: '11px 14px' }}><span className="badge badge-blue">{p.className}</span></td>
                    <td style={{ padding: '11px 14px', fontSize: 13, whiteSpace: 'nowrap' }}><Link href={`/billing/invoice?id=${p.id}`} className="action-link">{p.invoiceNo}</Link></td>
                    <td style={{ padding: '11px 14px', fontSize: 13, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{p.termName}</td>
                    <td style={{ padding: '11px 14px' }}><span style={{ fontFamily: 'var(--font-heading)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>{formatAmount(p.totalMinor)}</span></td>
                    <td style={{ padding: '11px 14px' }}><span style={{ fontFamily: 'var(--font-heading)', fontSize: 13, fontWeight: 600, color: '#15803d' }}>{formatAmount(p.paidMinor)}</span></td>
                    <td style={{ padding: '11px 14px' }}><span style={{ fontFamily: 'var(--font-heading)', fontSize: 13, fontWeight: 600, color: owedOn(p) > 0 ? '#b91c1c' : '#15803d' }}>{formatAmount(owedOn(p))}</span>
                      {paidOver(p) > 0 && <div style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{formatAmount(paidOver(p))} paid over</div>}
                    </td>
                    <td style={{ padding: '11px 14px' }}>
                      {owedOn(p) === 0
                        ? <span className="status-paid"><CheckCircle size={11} /> Paid</span>
                        : <span className="status-owing"><AlertCircle size={11} /> Owing</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={page} totalPages={totalPages} totalItems={searched.length} pageSize={PAGE_SIZE} onPage={setPage} />
        </div>
      </div>
    </div>
  )
}