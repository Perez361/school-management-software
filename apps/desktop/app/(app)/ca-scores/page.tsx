'use client'
import { useState, useEffect } from 'react'
import { CheckCircle, ClipboardList, Users, Plus, Trash2, ChevronDown, ChevronUp } from 'lucide-react'
import { api, Student, Subject, Class, CAEntry as CAScoreEntry } from '@/lib/api'
import { refusedPupils, withoutPupils } from '@/lib/offline/describe'
import { toTitleCase } from '@/lib/utils'
import { useLoad } from '@/lib/use-load'
import { useLiveData } from '@/lib/live-data'
import { TermSelect, useSelectedTerm } from '@/lib/terms'

const labelStyle: React.CSSProperties = {
  display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600,
  color: 'var(--text-secondary)', marginBottom: 5, letterSpacing: '0.04em',
}
const selectStyle: React.CSSProperties = {
  width: '100%', padding: '9px 13px', background: 'var(--surface-2)',
  border: '1.5px solid var(--border)', borderRadius: 8,
  fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none',
}
const inputStyle: React.CSSProperties = {
  width: '100%', padding: '9px 13px', background: 'var(--surface-2)',
  border: '1.5px solid var(--border)', borderRadius: 8,
  fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none',
}

const ASSESSMENT_TYPES = [
  { value: 'classExercise', label: 'Class Exercise' },
  { value: 'homeWork',      label: 'Homework'       },
  { value: 'classTest',     label: 'Class Test'     },
  { value: 'midTermExam',   label: 'Mid-Term Exam'  },
]

/** CA = (Σscore / ΣmaxScore) × 50, max 50 */
function computeCAFromEntries(entries: CAScoreEntry[]): number | null {
  if (entries.length === 0) return null
  const totalScore = entries.reduce((s, e) => s + e.score, 0)
  const totalMax   = entries.reduce((s, e) => s + e.maxScore, 0)
  if (totalMax === 0) return null
  return Math.min(50, Math.round((totalScore / totalMax) * 50 * 100) / 100)
}

function caColor(ca: number | null) {
  if (ca === null) return 'var(--text-muted)'
  if (ca >= 40) return '#15803d'
  if (ca >= 30) return '#C9A84C'
  if (ca >= 20) return '#d97706'
  return '#b91c1c'
}
function caBg(ca: number | null) {
  if (ca === null) return 'var(--surface-2)'
  if (ca >= 40) return 'rgba(22,163,74,0.08)'
  if (ca >= 30) return 'rgba(201,168,76,0.1)'
  if (ca >= 20) return 'rgba(217,119,6,0.08)'
  return 'rgba(185,28,28,0.08)'
}

export default function CAScoresPage() {
  const { version, bump } = useLiveData()
  const [classes,      setClasses]     = useState<Class[]>([])
  const [subjects,     setSubjects]    = useState<Subject[]>([])
  const [students,     setStudents]    = useState<Student[]>([])
  const [classId,      setClassId]     = useState('')
  const [subjectId,    setSubjectId]   = useState('')
  const [termId,       setTermId]      = useSelectedTerm()
  const [tab,          setTab]         = useState<'entry' | 'summary'>('entry')

  // Batch entry state
  const [assessType,   setAssessType]  = useState('classExercise')
  const [maxScore,     setMaxScore]    = useState('100')
  const [batchScores,  setBatchScores] = useState<Record<string, string>>({})
  const [saving,       setSaving]      = useState(false)
  const [saved,        setSaved]       = useState(false)
  const [batchError,   setBatchError]  = useState('')

  // Summary state
  const [loadedEntries, setEntries]   = useState<CAScoreEntry[]>([])
  const [expanded,     setExpanded]    = useState<Record<string, boolean>>({})
  const [deleting,     setDeleting]    = useState<string | null>(null)

  useEffect(() => {
    Promise.all([api.getClasses(), api.getSubjects()]).then(([c, s]) => {
      setClasses(c); setSubjects(s)
    }).catch(() => {})
  }, [version])

  useEffect(() => {
    if (!classId) return
    api.getStudents({ classId }).then(data => {
      setStudents(data)
      const init: Record<string, string> = {}
      data.forEach(s => { init[s.id] = '' })
      setBatchScores(init)
    })
  }, [classId])

  // The summary tab's entries, loaded while that tab is open.
  const summaryReady = tab === 'summary' && !!classId && !!subjectId && !!termId
  const summary = useLoad(async () => {
    if (!summaryReady) return
    try { setEntries(await api.getCAEntries({ classId, subjectId, termId })) }
    catch { /* keeps the last entries */ }
  }, [summaryReady, classId, subjectId, termId], { live: true })
  const loadingSum = summary.loading && summaryReady
  const loadEntries = summary.reload
  const entries = classId && subjectId && termId ? loadedEntries : []

  async function saveBatch() {
    if (!subjectId) return
    const mx = parseFloat(maxScore)
    if (isNaN(mx) || mx <= 0) { setBatchError('Enter a valid max score'); return }
    const filled = Object.entries(batchScores).filter(([, v]) => v.trim() !== '')
    if (filled.length === 0) { setBatchError('Enter at least one score'); return }
    // Validate each score does not exceed maxScore
    const overLimit = filled.filter(([, v]) => parseFloat(v) > mx)
    if (overLimit.length > 0) {
      setBatchError(`${overLimit.length} score(s) exceed the max score of ${mx}. Please correct them.`); return
    }
    const negative = filled.filter(([, v]) => parseFloat(v) < 0)
    if (negative.length > 0) { setBatchError('Scores cannot be negative.'); return }
    setSaving(true); setSaved(false); setBatchError('')
    try {
      await api.addCAEntries({
        subjectId,
        termId: termId || undefined,
        assessmentType: assessType,
        maxScore: mx,
        entries: filled.map(([sid, v]) => ({ studentId: sid, score: parseFloat(v) })),
      })
      setSaved(true)
      setBatchScores(prev => { const r = { ...prev }; Object.keys(r).forEach(k => { r[k] = '' }); return r })
      bump()
      setTimeout(() => setSaved(false), 3000)
    } catch (e: unknown) {
      const { ids, message } = refusedPupils(e)
      if (ids.size > 0) { setStudents(rows => rows.filter(s => !ids.has(s.id))); setBatchScores(marks => withoutPupils(marks, ids)) }
      setBatchError(message)
    } finally {
      setSaving(false)
    }
  }

  async function deleteEntry(id: string) {
    setDeleting(id)
    try {
      await api.deleteCAEntry(id)
      setEntries(prev => prev.filter(e => e.id !== id))
    } finally {
      setDeleting(null)
    }
  }

  // Group entries by studentId for summary
  const byStudent: Record<string, CAScoreEntry[]> = {}
  entries.forEach(e => {
    if (!byStudent[e.studentId]) byStudent[e.studentId] = []
    byStudent[e.studentId].push(e)
  })

  const filledCount = Object.values(batchScores).filter(v => v.trim() !== '').length

  const ready = !!classId && !!subjectId

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>

      {/* Header */}
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
            <div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} />
            <span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Academics</span>
          </div>
          <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(20px,4vw,26px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Cumulative Assessments</h1>
          <p style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>
            The CA is the student’s total score divided by the total possible score, scaled to 50
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(201,168,76,0.08)', border: '1px solid rgba(201,168,76,0.2)', borderRadius: 9, padding: '8px 14px', flexShrink: 0 }}>
          <ClipboardList size={14} color="var(--gold)" />
          <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--navy)', fontWeight: 600 }}>CA out of 50</span>
        </div>
      </div>

      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', display: 'flex', flexDirection: 'column', gap: 16 }}>

        {/* Filters */}
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: 'clamp(14px,3vw,20px) clamp(16px,3vw,24px)' }}>
          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 14 }}>Select Class & Subject</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 14 }}>
            <div>
              <label style={labelStyle}>Class *</label>
              <select style={selectStyle} value={classId} onChange={e => { setClassId(e.target.value); setSubjectId(''); setStudents([]); setBatchScores({}) }}>
                <option value="">Select class</option>
                {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label style={labelStyle}>Subject *</label>
              <select style={selectStyle} value={subjectId} onChange={e => setSubjectId(e.target.value)}>
                <option value="">Select subject</option>
                {subjects.map(s => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
              </select>
            </div>
            <div>
              <label style={labelStyle}>Term</label>
              <TermSelect value={termId} onChange={setTermId} style={selectStyle} />
            </div>
          </div>
        </div>

        {/* Tabs */}
        {ready && (
          <div className="tab-switcher-mobile" style={{ display: 'flex', gap: 4, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 4, width: 'fit-content' }}>
            {(['entry', 'summary'] as const).map(t => (
              <button key={t} onClick={() => setTab(t)} style={{
                padding: '8px 20px', borderRadius: 9, border: 'none', cursor: 'pointer',
                fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600,
                background: tab === t ? 'var(--navy)' : 'transparent',
                color: tab === t ? 'var(--gold-pale)' : 'var(--text-secondary)',
                transition: 'all 0.15s',
              }}>
                {t === 'entry' ? 'Add Assessment' : 'Summary & Manage'}
              </button>
            ))}
          </div>
        )}

        {/* ── ADD ASSESSMENT TAB ── */}
        {ready && tab === 'entry' && (
          <>
            {/* Assessment config */}
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: 'clamp(14px,3vw,20px) clamp(16px,3vw,24px)' }}>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 14 }}>Assessment Details</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 14 }}>
                <div>
                  <label style={labelStyle}>Assessment Type *</label>
                  <select style={selectStyle} value={assessType} onChange={e => setAssessType(e.target.value)}>
                    {ASSESSMENT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Max Score (marks out of) *</label>
                  <input type="number" min="1" step="1" style={inputStyle} value={maxScore}
                    onChange={e => setMaxScore(e.target.value)} placeholder="e.g. 20" />
                </div>
              </div>
              <p style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)', marginTop: 10 }}>
                Each student&apos;s score will be added as a new entry. Their CA is always{' '}
                <strong>all their scores added up, divided by all the possible marks, times 50</strong>.
              </p>
            </div>

            {/* Score entry table */}
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
              <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Users size={14} color="var(--gold)" />
                  <span style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>
                    {students.length} students &mdash; {filledCount} filled
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {saved && (
                    <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: '#15803d', display: 'flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
                      <CheckCircle size={14} /> Saved!
                    </span>
                  )}
                  {batchError && <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: '#b91c1c' }}>{batchError}</span>}
                  <button
                    onClick={saveBatch}
                    disabled={saving}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '9px 18px', background: 'var(--navy)', color: 'var(--gold-pale)', border: 'none', borderRadius: 9, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.7 : 1 }}
                  >
                    <Plus size={14} />{saving ? 'Saving…' : `Add ${ASSESSMENT_TYPES.find(t => t.value === assessType)?.label ?? ''} Scores`}
                  </button>
                </div>
              </div>

              <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' } as React.CSSProperties}>
                <div style={{ minWidth: 500 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '36px 1fr 120px 120px', gap: 8, padding: '10px 20px', background: 'var(--gold-pale)', borderBottom: '1px solid var(--border)' }}>
                    {['#', 'Student Name', 'Student ID', `Score / ${maxScore || '?'}`].map(h => (
                      <div key={h} style={{ fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.07em', textTransform: 'uppercase' }}>{h}</div>
                    ))}
                  </div>
                  {students.map((s, i) => (
                    <div key={s.id} style={{ display: 'grid', gridTemplateColumns: '36px 1fr 120px 120px', gap: 8, padding: '9px 20px', alignItems: 'center', borderBottom: i < students.length - 1 ? '1px solid var(--border-soft)' : 'none', background: i % 2 === 0 ? 'transparent' : 'rgba(201,168,76,0.015)' }}>
                      <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-muted)' }}>{i + 1}</div>
                      <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{toTitleCase(s.name)}</div>
                      <div style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--text-muted)', background: 'var(--surface-2)', padding: '2px 8px', borderRadius: 5 }}>{s.studentNo}</div>
                      {(() => {
                        const val = batchScores[s.id] ?? ''
                        const mx = parseFloat(maxScore)
                        const exceedsMax = val !== '' && !isNaN(mx) && parseFloat(val) > mx
                        const isNeg = val !== '' && parseFloat(val) < 0
                        const invalid = exceedsMax || isNeg
                        return (
                          <div style={{ position: 'relative' }}>
                            <input
                              type="number" min="0" step="0.5"
                              placeholder="—"
                              value={val}
                              onChange={e => setBatchScores(prev => ({ ...prev, [s.id]: e.target.value }))}
                              style={{ width: '100%', padding: '6px 10px', textAlign: 'center', background: invalid ? '#fef2f2' : 'var(--surface-2)', border: `1.5px solid ${invalid ? '#fecaca' : val ? 'var(--navy)' : 'var(--border)'}`, borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: invalid ? '#b91c1c' : 'var(--text-primary)', outline: 'none' }}
                            />
                            {exceedsMax && <div style={{ position: 'absolute', top: '100%', left: 0, fontSize: 10, color: '#b91c1c', fontFamily: 'var(--font-body)', whiteSpace: 'nowrap', marginTop: 2 }}>Max is {mx}</div>}
                          </div>
                        )
                      })()}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}

        {/* ── SUMMARY TAB ── */}
        {ready && tab === 'summary' && (
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
            <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <ClipboardList size={14} color="var(--gold)" />
                <span style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>
                  {loadingSum ? 'Loading…' : `${Object.keys(byStudent).length} students with entries`}
                </span>
              </div>
              <button onClick={loadEntries} style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', background: 'none', border: '1px solid var(--border)', borderRadius: 7, padding: '5px 12px', cursor: 'pointer' }}>
                Refresh
              </button>
            </div>

            {students.length === 0 ? (
              <div style={{ padding: '40px 20px', textAlign: 'center', fontFamily: 'var(--font-body)', fontSize: 14, color: 'var(--text-muted)' }}>
                No students in this class.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' } as React.CSSProperties}>
                <div style={{ minWidth: 560 }}>
                  {/* Header */}
                  <div style={{ display: 'grid', gridTemplateColumns: '36px 1fr 120px 80px 80px 28px', gap: 8, padding: '10px 20px', background: 'var(--gold-pale)', borderBottom: '1px solid var(--border)' }}>
                    {['#', 'Student', 'Student ID', 'Entries', 'CA /50', ''].map(h => (
                      <div key={h} style={{ fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.07em', textTransform: 'uppercase' }}>{h}</div>
                    ))}
                  </div>

                  {students.map((s, i) => {
                    const studentEntries = byStudent[s.id] ?? []
                    const ca = computeCAFromEntries(studentEntries)
                    const isExpanded = expanded[s.id] ?? false

                    // Group entries by type
                    const byType: Record<string, CAScoreEntry[]> = {}
                    studentEntries.forEach(e => {
                      if (!byType[e.assessmentType]) byType[e.assessmentType] = []
                      byType[e.assessmentType].push(e)
                    })

                    return (
                      <div key={s.id} style={{ borderBottom: i < students.length - 1 ? '1px solid var(--border-soft)' : 'none' }}>
                        {/* Row */}
                        <div style={{ display: 'grid', gridTemplateColumns: '36px 1fr 120px 80px 80px 28px', gap: 8, padding: '10px 20px', alignItems: 'center', background: i % 2 === 0 ? 'transparent' : 'rgba(201,168,76,0.015)' }}>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-muted)' }}>{i + 1}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{toTitleCase(s.name)}</div>
                          <div style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--text-muted)', background: 'var(--surface-2)', padding: '2px 8px', borderRadius: 5 }}>{s.studentNo}</div>
                          <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)' }}>
                            {studentEntries.length > 0 ? `${studentEntries.length} entries` : <span style={{ color: 'var(--border)' }}>—</span>}
                          </div>
                          <div>
                            {ca !== null
                              ? <span style={{ display: 'inline-block', fontFamily: 'var(--font-heading)', fontSize: 13, fontWeight: 700, color: caColor(ca), background: caBg(ca), padding: '3px 8px', borderRadius: 7, minWidth: 36, textAlign: 'center' }}>{ca}</span>
                              : <span style={{ color: 'var(--border)', fontSize: 16 }}>—</span>
                            }
                          </div>
                          <button
                            onClick={() => setExpanded(prev => ({ ...prev, [s.id]: !isExpanded }))}
                            disabled={studentEntries.length === 0}
                            style={{ background: 'none', border: 'none', cursor: studentEntries.length === 0 ? 'default' : 'pointer', color: 'var(--text-muted)', padding: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: studentEntries.length === 0 ? 0.3 : 1 }}
                          >
                            {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          </button>
                        </div>

                        {/* Expanded entries */}
                        {isExpanded && studentEntries.length > 0 && (
                          <div style={{ background: 'rgba(201,168,76,0.04)', borderTop: '1px solid var(--border-soft)', padding: '8px 20px 12px 52px' }}>
                            {ASSESSMENT_TYPES.filter(t => byType[t.value]?.length).map(atype => (
                              <div key={atype.value} style={{ marginBottom: 10 }}>
                                <div style={{ fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, color: 'var(--gold)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 6 }}>
                                  {atype.label}
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                  {byType[atype.value].map(entry => (
                                    <div key={entry.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '4px 10px 4px 8px' }}>
                                      <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--navy)' }}>
                                        {entry.score} / {entry.maxScore}
                                      </span>
                                      <span style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>
                                        ({Math.round(entry.score / entry.maxScore * 100)}%)
                                      </span>
                                      <button
                                        onClick={() => deleteEntry(entry.id)}
                                        disabled={deleting === entry.id}
                                        style={{ background: 'none', border: 'none', cursor: deleting === entry.id ? 'wait' : 'pointer', color: '#b91c1c', opacity: deleting === entry.id ? 0.5 : 1, padding: '0 2px', display: 'flex', alignItems: 'center' }}
                                        title="Delete this entry"
                                      >
                                        <Trash2 size={12} />
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ))}
                            {/* Running CA breakdown */}
                            <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border-soft)', fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-secondary)' }}>
                              Scored {studentEntries.reduce((s, e) => s + e.score, 0).toFixed(1)} out of {studentEntries.reduce((s, e) => s + e.maxScore, 0).toFixed(1)}, so the CA is{' '}
                              <strong style={{ color: caColor(ca) }}>{ca ?? '—'} out of 50</strong>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Empty state */}
        {!ready && (
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: '48px 20px', textAlign: 'center' }}>
            <Users size={22} color="var(--navy)" style={{ display: 'block', margin: '0 auto 12px' }} />
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 14, fontWeight: 500, color: 'var(--navy)', marginBottom: 4 }}>Select a class and subject to begin</div>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-muted)' }}>CA scores are per class, subject and term</div>
          </div>
        )}
      </div>
    </div>
  )
}
