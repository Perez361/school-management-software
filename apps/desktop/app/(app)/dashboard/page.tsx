'use client'
// The school dashboard, laid out as a ledger: a band of the school's totals and
// fees, one row per class (enrolment and fees), a narrow column of quick
// actions, top students and recent payments, and the charts underneath.
// Click a class to see its bills (or its results, for staff without billing).
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronRight } from 'lucide-react'
import RankBadge from '@/components/RankBadge'
import { api, type Dashboard, type Payment } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { formatAmount, formatMoney, timeAgo } from '@/lib/format'
import { useTerms } from '@/lib/terms'
import { useLoad } from '@/lib/use-load'
import DashboardCharts from './DashboardCharts'

interface ClassRow {
  id: string
  name: string
  students: number
  collected: number
  owed: number
  /** 0–100, null when nothing is billed */
  rate: number | null
}
type SortKey = 'name' | 'students' | 'collected' | 'owed' | 'rate'

const QUICK_ACTIONS = [
  { label: 'Add New Student', href: '/students/new' },
  { label: 'Record Payment', href: '/billing/new' },
  { label: 'Enter Results', href: '/results/enter' },
  { label: 'Generate Reports', href: '/reports' },
]

const num: React.CSSProperties = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
const th: React.CSSProperties = { padding: '9px 12px', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--text-secondary)', background: 'var(--gold-pale)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', cursor: 'pointer', userSelect: 'none' }
const td: React.CSSProperties = { padding: '10px 12px', fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', borderBottom: '1px solid var(--border-soft)', whiteSpace: 'nowrap' }
const foot: React.CSSProperties = { ...td, fontWeight: 700, background: 'var(--gold-pale)' }
const railHead: React.CSSProperties = { padding: '10px 14px', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-soft)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }
const empty: React.CSSProperties = { padding: 14, fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-muted)' }

/** Classes in the order a school lists them (nursery, KG, primary, JHS, SHS), not alphabetically. */
function schoolOrder(name: string): number {
  const n = name.toLowerCase()
  if (/^(creche|nursery)/.test(n)) return 0
  if (/^kg/.test(n)) return 1
  if (/^(primary|class|p\s?\d|basic|grade)/.test(n)) return 2
  if (/^(jhs|jss|form)/.test(n)) return 3
  if (/^shs/.test(n)) return 4
  return 5
}

const rateOf = (collected: number, owed: number) => (collected + owed > 0 ? Math.round((collected / (collected + owed)) * 100) : null)

export default function DashboardPage() {
  const router = useRouter()
  const { user, can } = useAuth()
  const { currentTerm } = useTerms()
  const billing = can('billing')
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [payments, setPayments] = useState<Payment[]>([])
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 })

  // Refreshed every 30 seconds, so payments taken on other computers show up.
  const { loading } = useLoad(async () => {
    const [d, p] = await Promise.all([
      api.getDashboard().catch(() => null),
      billing ? api.getPayments().catch(() => [] as Payment[]) : [] as Payment[],
    ])
    if (d) setDashboard(d)
    setPayments(p.slice(0, 6))
  }, [billing], { live: true })

  const rows: ClassRow[] = (dashboard?.enrolmentByClass ?? []).map((c) => {
    const fees = dashboard?.feesByClass.find((f) => f.classId === c.classId)
    const collected = fees?.collectedMinor ?? 0
    const owed = fees?.outstandingMinor ?? 0
    return { id: c.classId, name: c.className, students: c.students, collected, owed, rate: rateOf(collected, owed) }
  })
  const value = (r: ClassRow): number | string => {
    switch (sort.key) {
      case 'name': return `${schoolOrder(r.name)}-${r.name}`
      case 'students': return r.students
      case 'collected': return r.collected
      case 'owed': return r.owed
      case 'rate': return r.rate ?? -1
    }
  }
  rows.sort((a, b) => {
    const x = value(a)
    const y = value(b)
    return (typeof x === 'string' ? x.localeCompare(String(y), undefined, { numeric: true }) : x - Number(y)) * sort.dir
  })
  const sortBy = (key: SortKey) => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === 'name' ? 1 : -1 }))
  const head = (key: SortKey, label: string, right = false) => (
    <th key={key} style={{ ...th, ...(right ? { textAlign: 'right' } : {}) }} onClick={() => sortBy(key)} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        {label}{sort.key === key && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
      </span>
    </th>
  )

  const collected = dashboard?.fees.collectedMinor ?? 0
  const outstanding = dashboard?.fees.outstandingMinor ?? 0
  const rate = rateOf(collected, outstanding) ?? 0
  const totals = rows.reduce((t, r) => ({ students: t.students + r.students, collected: t.collected + r.collected, owed: t.owed + r.owed }), { students: 0, collected: 0, owed: 0 })
  const classLink = (id: string) => (billing ? `/billing?classId=${id}` : `/results?classId=${id}`)
  const termLabel = currentTerm?.label ?? 'No current term'

  const band = [
    { label: 'Total Students', value: dashboard ? dashboard.totals.students.toLocaleString() : '—', note: dashboard ? `${dashboard.gender.male} boys · ${dashboard.gender.female} girls` : 'enrolled', href: '/students' },
    { label: 'Total Staff', value: dashboard ? String(dashboard.totals.staff) : '—', note: 'active', href: '/staff' },
    { label: 'Classes', value: dashboard ? String(dashboard.totals.classes) : '—', note: 'running', href: '/classes' },
    { label: 'Parents', value: dashboard ? dashboard.totals.parents.toLocaleString() : '—', note: 'registered', href: '/parents' },
    ...(billing ? [
      { label: 'Fees Collected', value: formatAmount(collected), note: `GH₵ · ${rate}% of billed`, href: '/billing', bar: rate },
      { label: 'Outstanding', value: formatAmount(outstanding), note: 'GH₵ · view unpaid', href: '/billing?status=owing' },
    ] : []),
  ]

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)', padding: 'clamp(14px,2.5vw,24px)' }}>
      <style>{`
        .ledger-grid { display: grid; grid-template-columns: minmax(0,1fr) minmax(260px,300px); gap: 14px; align-items: start; }
        /* The side column goes below the class table until every table column fits beside it. */
        @media (max-width: 1300px) { .ledger-grid { grid-template-columns: minmax(0,1fr); } }
        .ledger-row:hover td, .ledger-cell:hover, .ledger-action:hover { background: var(--gold-pale); }
        .ledger-row { cursor: pointer; }
        .ledger-band { display: grid; grid-template-columns: repeat(auto-fit,minmax(140px,1fr)); margin-bottom: 14px; }
        .ledger-cell + .ledger-cell { border-left: 1px solid var(--border-soft); }
        /* Six cells don't fit in one row here: two even rows of three. */
        @media (max-width: 1160px) {
          .ledger-band.six { grid-template-columns: repeat(3,1fr); }
          .ledger-band.six .ledger-cell:nth-child(4) { border-left: none; }
          .ledger-band.six .ledger-cell:nth-child(n+4) { border-top: 1px solid var(--border-soft); }
        }
      `}</style>

      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.01em' }}>School Dashboard</h1>
          <p style={{ fontFamily: 'var(--font-body)', fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>Welcome back, {user?.name ?? 'Administrator'}</p>
        </div>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--navy)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 999, padding: '5px 12px' }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--gold)' }} /> {termLabel}
        </span>
      </div>

      {/* The school's totals and fees */}
      <div className={`card ledger-band${band.length === 6 ? ' six' : ''}`}>
        {band.map((b) => (
          <Link key={b.label} href={b.href} className="ledger-cell" style={{ padding: '12px 14px', textDecoration: 'none' }}>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>{b.label}</div>
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)', fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>{b.value}</div>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-secondary)' }}>{b.note}</div>
            {'bar' in b && (
              <div style={{ height: 3, borderRadius: 2, background: 'var(--border-soft)', marginTop: 6, overflow: 'hidden' }}>
                <div style={{ width: `${b.bar}%`, height: '100%', background: 'var(--gold)' }} />
              </div>
            )}
          </Link>
        ))}
      </div>

      <div className="ledger-grid">
        {/* One row per class */}
        <div className="card" style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: billing ? 560 : 320 }}>
            <thead>
              <tr>
                {head('name', 'Class')}
                {head('students', 'Students', true)}
                {billing && head('collected', 'Collected (GH₵)', true)}
                {billing && head('owed', 'Outstanding (GH₵)', true)}
                {billing && head('rate', 'Collection')}
                <th style={{ ...th, cursor: 'default', width: 28 }} />
              </tr>
            </thead>
            <tbody>
              {loading && !dashboard && [1, 2, 3, 4, 5].map((i) => (
                <tr key={i}><td style={td} colSpan={6}><div className="skeleton skeleton-text" style={{ width: `${40 + i * 8}%` }} /></td></tr>
              ))}
              {dashboard && rows.length === 0 && <tr><td style={{ ...td, color: 'var(--text-muted)' }} colSpan={6}>No classes yet.</td></tr>}
              {rows.map((r) => (
                <tr key={r.id} className="ledger-row" onClick={() => router.push(classLink(r.id))}>
                  <td style={{ ...td, fontWeight: 700 }}>
                    <Link href={classLink(r.id)} onClick={(e) => e.stopPropagation()} style={{ color: 'var(--navy)', textDecoration: 'none' }}>{r.name}</Link>
                  </td>
                  <td style={{ ...td, ...num }}>{r.students}</td>
                  {billing && <td style={{ ...td, ...num }}>{formatAmount(r.collected)}</td>}
                  {billing && <td style={{ ...td, ...num, color: r.owed > 0 ? '#b45309' : 'var(--text-muted)' }}>{formatAmount(r.owed)}</td>}
                  {billing && (
                    <td style={td}>
                      {r.rate === null ? <span style={{ color: 'var(--text-muted)' }}>nothing billed</span> : (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ width: 80, height: 6, borderRadius: 3, background: 'var(--border-soft)', overflow: 'hidden', display: 'inline-block' }}>
                            <span style={{ display: 'block', width: `${r.rate}%`, height: '100%', background: r.rate >= 80 ? '#15803d' : r.rate >= 50 ? 'var(--gold)' : '#b91c1c' }} />
                          </span>
                          <span style={{ ...num, fontWeight: 600, minWidth: 34 }}>{r.rate}%</span>
                        </span>
                      )}
                    </td>
                  )}
                  <td style={{ ...td, color: 'var(--text-muted)' }}><ChevronRight size={14} /></td>
                </tr>
              ))}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr>
                  <td style={foot}>All classes</td>
                  <td style={{ ...foot, ...num }}>{totals.students}</td>
                  {billing && <td style={{ ...foot, ...num }}>{formatAmount(totals.collected)}</td>}
                  {billing && <td style={{ ...foot, ...num }}>{formatAmount(totals.owed)}</td>}
                  {billing && <td style={foot}>{rate}%</td>}
                  <td style={foot} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* Quick actions, top students, recent payments */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="card">
            <div style={railHead}><span>Quick Actions</span></div>
            {QUICK_ACTIONS.map((a) => (
              <Link key={a.href} href={a.href} className="ledger-action" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 14px', borderBottom: '1px solid var(--border-soft)', fontFamily: 'var(--font-body)', fontSize: 12.5, fontWeight: 600, color: 'var(--navy)', textDecoration: 'none' }}>
                {a.label} <ArrowUpRight size={12} color="var(--text-muted)" />
              </Link>
            ))}
          </div>

          <div className="card">
            <div style={railHead}><span>Top Students</span><span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500, color: 'var(--text-muted)' }}>by average</span></div>
            {!dashboard || dashboard.topStudents.length === 0 ? <div style={empty}>No results entered yet.</div>
              : dashboard.topStudents.map((s, i) => (
                <div key={s.studentId} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 14px', borderBottom: '1px solid var(--border-soft)', fontFamily: 'var(--font-body)', fontSize: 12.5 }}>
                  <RankBadge position={i + 1} size={22} />
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.studentName} <span style={{ color: 'var(--text-muted)' }}>{s.className}</span></span>
                  <strong style={num}>{s.average.toFixed(1)}%</strong>
                </div>
              ))}
          </div>

          {billing && (
            <div className="card">
              <div style={railHead}><span>Recent Payments</span><Link href="/billing" style={{ color: 'var(--crimson-mid)', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 700, textDecoration: 'none' }}>View all</Link></div>
              {payments.length === 0 ? <div style={empty}>No payments recorded yet.</div>
                : payments.map((p) => (
                  <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 14px', borderBottom: '1px solid var(--border-soft)', fontFamily: 'var(--font-body)', fontSize: 12.5 }}>
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.studentName}</span>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{p.receiptNo}{p.invoiceNo ? ` · ${p.invoiceNo}` : ''} · {timeAgo(p.paidAt)}</span>
                    </span>
                    <strong style={{ ...num, color: p.status === 'reversed' ? 'var(--text-muted)' : '#15803d', textDecoration: p.status === 'reversed' ? 'line-through' : 'none', whiteSpace: 'nowrap' }}>{formatMoney(p.amountMinor)}</strong>
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>

      {/* The charts */}
      {dashboard && (
        <div style={{ marginTop: 14 }}>
          <DashboardCharts
            feeByClass={dashboard.feesByClass.map((r) => ({ class: r.className, collected: r.collectedMinor / 100, outstanding: r.outstandingMinor / 100 }))}
            enrolmentByClass={dashboard.enrolmentByClass.map((r) => ({ class: r.className, count: r.students }))}
            genderStats={dashboard.gender}
            termLabel={termLabel}
          />
        </div>
      )}
    </div>
  )
}
