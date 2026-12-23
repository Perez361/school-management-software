'use client'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarCheck, Save, CheckCircle2, XCircle, Clock, MinusCircle, BarChart2 } from 'lucide-react'
import { api, Class, AttendanceRow, ClassAttendanceRow } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { useLiveData } from '@/lib/live-data'
import { TermSelect, useSelectedTerm } from '@/lib/terms'
import { today } from '@/lib/format'
import { errorMessage } from '@/lib/utils'
import { refusedPupils, withoutPupils } from '@/lib/offline/describe'
import { useLoad } from '@/lib/use-load'

type Status = 'present' | 'absent' | 'late' | 'excused'
type Tab = 'daily' | 'summary'

const STATUS_OPTIONS: { value: Status; label: string; color: string; bg: string; icon: React.ReactNode }[] = [
  { value: 'present', label: 'Present', color: '#15803d', bg: 'rgba(22,163,74,0.1)', icon: <CheckCircle2 size={14} /> },
  { value: 'absent',  label: 'Absent',  color: '#b91c1c', bg: 'rgba(185,28,28,0.1)', icon: <XCircle size={14} /> },
  { value: 'late',    label: 'Late',    color: '#b45309', bg: 'rgba(180,83,9,0.1)',  icon: <Clock size={14} /> },
  { value: 'excused', label: 'Excused', color: '#6b7280', bg: 'rgba(107,114,128,0.1)', icon: <MinusCircle size={14} /> },
]

const inp: React.CSSProperties = { padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none' }

export default function AttendancePage() {
  const { can } = useAuth()
  const { bump } = useLiveData()
  const router = useRouter()
  useEffect(() => { if (!can('attendance')) router.replace('/dashboard') }, [can, router])

  const [tab, setTab]             = useState<Tab>('daily')
  const [classes, setClasses]     = useState<Class[]>([])
  const [classId, setClassId]     = useState('')
  const [date, setDate]           = useState(today())
  const [termId, setTermId]       = useSelectedTerm()
  const [students, setStudents]   = useState<AttendanceRow[]>([])
  const [statuses, setStatuses]   = useState<Record<string, Status>>({})
  const [saving, setSaving]       = useState(false)
  const [saved, setSaved]         = useState(false)
  const [error, setError]         = useState('')

  // Summary tab state
  const [sumClassId, setSumClassId] = useState('')
  const [sumTermId, setSumTermId]   = useSelectedTerm()
  const [summaryRows, setSummaryRows] = useState<ClassAttendanceRow[]>([])

  useEffect(() => { api.getClasses().then(setClasses).catch(() => {}) }, [])

  // Load students + existing attendance when class/date changes.
  // Not refreshed in the background: that would undo marks being entered.
  const lastRun = useRef(0)
  const register = useLoad(async () => {
    const run = ++lastRun.current
    if (!classId || !date) return
    // The register lists the class's active students, with today's status where taken.
    try {
      const rows = await api.getAttendance(classId, date)
      if (run !== lastRun.current) return
      setError('')
      setStudents(rows)
      const map: Record<string, Status> = {}
      rows.forEach(r => { map[r.studentId] = r.status ?? 'present' })
      setStatuses(map)
    } catch (e) {
      if (run !== lastRun.current) return
      // The marks of another class or day must not be saved under this one.
      setStudents([]); setStatuses({}); setError(errorMessage(e))
    }
  }, [classId, date])
  const loading = register.loading && !!classId && !!date

  async function handleSave() {
    if (!classId || !date || !termId) { setError('Please fill in all fields.'); return }
    setSaving(true); setError(''); setSaved(false)
    try {
      await api.saveAttendance({
        classId,
        date,
        termId,
        records: Object.entries(statuses).map(([studentId, status]) => ({ studentId, status })),
      })
      setSaved(true)
      bump()
      setTimeout(() => setSaved(false), 3000)
    } catch (e: unknown) {
      const { ids, message } = refusedPupils(e)
      if (ids.size > 0) { setStudents(rows => rows.filter(r => !ids.has(r.studentId))); setStatuses(marks => withoutPupils(marks, ids)) }
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  // Load class attendance summary
  const summary = useLoad(async () => {
    if (!sumClassId || !sumTermId) return
    try { setSummaryRows(await api.getClassAttendanceSummary(sumClassId, sumTermId)) }
    catch { /* keeps the last summary */ }
  }, [sumClassId, sumTermId])
  const sumLoading = summary.loading && !!sumClassId && !!sumTermId

  const dailySummary = Object.values(statuses).reduce((acc, s) => { acc[s] = (acc[s] || 0) + 1; return acc }, {} as Record<string, number>)

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      {/* Header */}
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
            <div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} />
            <span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Academics</span>
          </div>
          <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(20px,4vw,26px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Attendance</h1>
          <p style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>{tab === 'daily' ? 'Record daily class attendance' : 'View term attendance summary by class'}</p>
        </div>
        {tab === 'daily' && students.length > 0 && (
          <button onClick={handleSave} disabled={saving || loading} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 20px', background: saved ? '#15803d' : 'var(--navy)', color: 'var(--gold-pale)', border: 'none', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap' }}>
            {saved ? <CheckCircle2 size={15} /> : <Save size={15} />}
            {saving ? 'Saving…' : saved ? 'Saved!' : 'Save Attendance'}
          </button>
        )}
      </div>

      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', display: 'flex', flexDirection: 'column', gap: 16 }}>

        {/* Tab switcher */}
        <div className="tab-switcher-mobile" style={{ display: 'flex', gap: 4, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 4, width: 'fit-content' }}>
          {([['daily', CalendarCheck, 'Daily Record'], ['summary', BarChart2, 'Term Summary']] as const).map(([t, Icon, label]) => (
            <button key={t} onClick={() => setTab(t)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 16px', borderRadius: 9, border: 'none', background: tab === t ? 'var(--navy)' : 'transparent', color: tab === t ? 'var(--gold-pale)' : 'var(--text-secondary)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: tab === t ? 600 : 400, cursor: 'pointer', transition: 'all 0.15s' }}>
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>

        {tab === 'daily' && <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: 'clamp(14px,2vw,20px)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 14 }}>
            <div>
              <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Class</label>
              <select value={classId} onChange={e => setClassId(e.target.value)} style={{ ...inp, width: '100%', cursor: 'pointer' }}>
                <option value="">Select class</option>
                {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Date</label>
              <input type="date" value={date} onChange={e => setDate(e.target.value)} style={{ ...inp, width: '100%' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Term</label>
              <TermSelect value={termId} onChange={setTermId} style={{ ...inp, width: '100%', cursor: 'pointer' }} />
            </div>
          </div>
        </div>}

        {tab === 'summary' && (
          <>
            {/* Summary filters */}
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: 'clamp(14px,2vw,20px)' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 14 }}>
                <div>
                  <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Class</label>
                  <select value={sumClassId} onChange={e => setSumClassId(e.target.value)} style={{ ...inp, width: '100%', cursor: 'pointer' }}>
                    <option value="">Select class</option>
                    {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>Term</label>
                  <TermSelect value={sumTermId} onChange={setSumTermId} style={{ ...inp, width: '100%', cursor: 'pointer' }} />
                </div>
              </div>
            </div>

            {/* Summary table */}
            {sumLoading && (
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
                {[1,2,3,4,5].map(i => (
                  <div key={i} style={{ padding: '13px 20px', borderBottom: '1px solid var(--border-soft)', display: 'flex', gap: 16 }}>
                    <div className="skeleton skeleton-text" style={{ width: 180 }} />
                    <div className="skeleton skeleton-text" style={{ width: 80 }} />
                    <div className="skeleton skeleton-text" style={{ width: 60 }} />
                    <div className="skeleton skeleton-text" style={{ width: 60 }} />
                  </div>
                ))}
              </div>
            )}

            {!sumLoading && sumClassId && sumTermId && summaryRows.length === 0 && (
              <div style={{ textAlign: 'center', padding: 40, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-muted)' }}>No attendance records found for this selection.</div>
            )}

            {!sumLoading && summaryRows.length > 0 && (
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
                {/* Scroll wrapper — needed for 8-column layout on mobile */}
                <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' } as React.CSSProperties}>
                  <div style={{ minWidth: 580 }}>
                    {/* column header */}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px 80px 70px 70px 70px 70px 70px', gap: 0, padding: '10px 20px', borderBottom: '1px solid var(--border)', background: 'var(--gold-pale)' }}>
                      {['Student', 'ID', 'Days', 'Present', 'Absent', 'Late', 'Excused', 'Rate'].map(h => (
                        <div key={h} style={{ fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>{h}</div>
                      ))}
                    </div>
                    {summaryRows.map((r, i) => {
                      const rate = r.totalDays > 0 ? Math.round((r.present / r.totalDays) * 100) : 0
                      const rateColor = rate >= 80 ? '#15803d' : rate >= 60 ? '#b45309' : '#b91c1c'
                      return (
                        <div key={r.studentId} style={{ display: 'grid', gridTemplateColumns: '1fr 90px 80px 70px 70px 70px 70px 70px', gap: 0, padding: '12px 20px', borderBottom: i < summaryRows.length - 1 ? '1px solid var(--border-soft)' : 'none', alignItems: 'center' }}>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>{r.studentName}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-muted)' }}>{r.studentNo}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)' }}>{r.totalDays}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: '#15803d', fontWeight: 600 }}>{r.present}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: '#b91c1c', fontWeight: 600 }}>{r.absent}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: '#b45309', fontWeight: 600 }}>{r.late}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: '#6b7280' }}>{r.excused}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: rateColor }}>{rate}%</div>
                        </div>
                      )
                    })}
                    {/* Footer totals */}
                    {(() => {
                      const total = summaryRows.reduce((a, r) => ({ totalDays: a.totalDays + r.totalDays, present: a.present + r.present, absent: a.absent + r.absent, late: a.late + r.late, excused: a.excused + r.excused }), { totalDays: 0, present: 0, absent: 0, late: 0, excused: 0 })
                      const avgRate = total.totalDays > 0 ? Math.round((total.present / total.totalDays) * 100) : 0
                      return (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px 80px 70px 70px 70px 70px 70px', gap: 0, padding: '11px 20px', background: 'var(--gold-pale)', borderTop: '2px solid var(--border)' }}>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: 'var(--navy)' }}>Totals ({summaryRows.length} students)</div>
                          <div />
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700 }}>{total.totalDays}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: '#15803d' }}>{total.present}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: '#b91c1c' }}>{total.absent}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: '#b45309' }}>{total.late}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: '#6b7280' }}>{total.excused}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: avgRate >= 80 ? '#15803d' : avgRate >= 60 ? '#b45309' : '#b91c1c' }}>{avgRate}%</div>
                        </div>
                      )
                    })()}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'daily' && (<>
        {error && <div style={{ padding: '12px 16px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', fontFamily: 'var(--font-body)', fontSize: 13, color: '#b91c1c' }}>{error}</div>}

        {/* Status badges */}
        {students.length > 0 && (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {STATUS_OPTIONS.map(s => (
              <span key={s.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 12px', borderRadius: 20, background: s.bg, color: s.color, fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600 }}>
                {s.icon} {dailySummary[s.value] || 0} {s.label}
              </span>
            ))}
          </div>
        )}

        {/* Student list */}
        {classId && !loading && !error && students.length === 0 && (
          <div style={{ textAlign: 'center', padding: 40, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-muted)' }}>No students in this class.</div>
        )}

        {loading && (
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
            {[1,2,3,4].map(i => (
              <div key={i} style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-soft)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div className="skeleton skeleton-text" style={{ width: 160 }} />
                <div style={{ display: 'flex', gap: 8 }}>
                  {[1,2,3,4].map(j => <div key={j} className="skeleton" style={{ width: 80, height: 32, borderRadius: 8 }} />)}
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && students.length > 0 && (
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
            {/* Quick-set all buttons */}
            <div style={{ padding: '10px 20px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>Mark all:</span>
              {STATUS_OPTIONS.map(s => (
                <button key={s.value} onClick={() => setStatuses(prev => { const next = { ...prev }; students.forEach(st => { next[st.studentId] = s.value }); return next })} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 11px', borderRadius: 7, border: `1px solid ${s.color}`, background: 'transparent', color: s.color, fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>
                  {s.icon} {s.label}
                </button>
              ))}
            </div>

            {students.map((s, i) => {
              const current = statuses[s.studentId] ?? 'present'
              const opt = STATUS_OPTIONS.find(o => o.value === current)!
              return (
                <div key={s.studentId} style={{ padding: '12px 20px', borderBottom: i < students.length - 1 ? '1px solid var(--border-soft)' : 'none', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ width: 32, height: 32, borderRadius: '50%', background: opt.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, color: opt.color, flexShrink: 0 }}>
                      {s.studentName.split(' ').map(n => n[0]).join('').slice(0, 2)}
                    </div>
                    <div>
                      <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>{s.studentName}</div>
                      <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>{s.studentNo}</div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {STATUS_OPTIONS.map(o => (
                      <button key={o.value} onClick={() => setStatuses(prev => ({ ...prev, [s.studentId]: o.value }))}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 8, border: `1.5px solid ${current === o.value ? o.color : 'var(--border)'}`, background: current === o.value ? o.bg : 'transparent', color: current === o.value ? o.color : 'var(--text-muted)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: current === o.value ? 700 : 400, cursor: 'pointer', transition: 'all 0.1s' }}>
                        {o.icon} {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        </>)}
      </div>
    </div>
  )
}
