'use client'
// Reports for a whole class or school, built on the server in the background
// (Phase 7), and publishing a term's results so each student's report card is
// ready for the parents' app. Needs a connection.
import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Download, Loader, Megaphone, RefreshCw, XCircle } from 'lucide-react'
import { api, type Class, type ReportJob, type ResultsPublication } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { formatDate } from '@/lib/format'
import { TermSelect, useSelectedTerm } from '@/lib/terms'

const POLL_MS = 4_000
const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }
const head: React.CSSProperties = { padding: '14px 20px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', display: 'flex', alignItems: 'center', gap: 10 }
const title: React.CSSProperties = { fontFamily: 'var(--font-heading)', fontSize: 15, fontWeight: 700, color: 'var(--navy)' }
const sub: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }
const label: React.CSSProperties = { display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }
const select: React.CSSProperties = { padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none' }
const primary: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 18px', background: 'var(--navy)', color: 'var(--gold-pale)', border: 'none', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }
const quiet: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: 'var(--surface-2)', color: 'var(--navy)', border: '1px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }

const KIND_LABEL: Record<ReportJob['kind'], string> = {
  report_cards: 'Report cards', fee_statements: 'Fee statements', publish_report_cards: 'Published report cards',
}
const busy = (j: Pick<ReportJob, 'status'>) => j.status === 'queued' || j.status === 'running'

function JobStatus({ job }: { job: Pick<ReportJob, 'status' | 'progress' | 'total' | 'error'> }) {
  const text: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 }
  if (job.status === 'queued') return <span style={{ ...text, color: 'var(--text-muted)' }}><Loader size={13} className="spin" /> Waiting to start</span>
  if (job.status === 'running') return <span style={{ ...text, color: '#b45309' }}><Loader size={13} className="spin" /> Building{job.total ? ` · ${job.progress} of ${job.total}` : '…'}</span>
  if (job.status === 'done') return <span style={{ ...text, color: '#15803d' }}><CheckCircle2 size={13} /> Ready{job.total ? ` · ${job.total}` : ''}</span>
  if (job.status === 'expired') return <span style={{ ...text, color: 'var(--text-muted)' }}>Removed after 7 days</span>
  return <span style={{ ...text, color: '#b91c1c' }} title={job.error ?? ''}><XCircle size={13} /> {job.error ?? 'Failed'}</span>
}

export default function BulkReports({ classes }: { classes: Class[] }) {
  const { can } = useAuth()
  const [kind, setKind] = useState<'report_cards' | 'fee_statements'>('report_cards')
  const [termId, setTermId] = useSelectedTerm()
  const [classId, setClassId] = useState('')
  const [jobs, setJobs] = useState<ReportJob[]>([])
  const [requesting, setRequesting] = useState(false)
  const [downloading, setDownloading] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(() => api.getReportJobs().then(setJobs).catch(() => {}), [])
  useEffect(() => { void load() }, [load])

  // Keep checking while anything is still being built.
  const anyBusy = jobs.some(busy)
  useEffect(() => {
    if (!anyBusy) return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [anyBusy, load])

  async function request() {
    setError(''); setRequesting(true)
    try {
      await api.requestReport({ kind, termId: termId || undefined, classId: classId || null })
      await load()
    } catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setRequesting(false) }
  }

  async function download(job: ReportJob) {
    setError(''); setDownloading(job.id)
    try { await api.downloadReport(job) }
    catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setDownloading('') }
  }

  const listed = jobs.filter((j) => j.kind !== 'publish_report_cards')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={card}>
        <div style={head}>
          <Download size={16} color="var(--gold)" />
          <div>
            <div style={title}>A class or the whole school</div>
            <div style={sub}>Built on the server while you keep working. Ready to download in a minute or two.</div>
          </div>
        </div>
        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end' }}>
            <div>
              <label style={label}>Report</label>
              <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} style={{ ...select, width: 190 }}>
                <option value="report_cards">Report cards</option>
                {can('billing') && <option value="fee_statements">Fee statements</option>}
              </select>
            </div>
            <div>
              <label style={label}>Term</label>
              <TermSelect value={termId} onChange={setTermId} style={{ ...select, width: 220 }} />
            </div>
            <div>
              <label style={label}>Class</label>
              <select value={classId} onChange={(e) => setClassId(e.target.value)} style={{ ...select, width: 200 }}>
                <option value="">All classes (whole school)</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <button type="button" onClick={request} disabled={requesting} style={{ ...primary, opacity: requesting ? 0.6 : 1 }}>
              {requesting ? 'Requesting…' : 'Build PDF'}
            </button>
          </div>
          {error && <div style={{ ...sub, color: '#b91c1c' }}>{error}</div>}

          {listed.length > 0 && (
            <div style={{ border: '1px solid var(--border-soft)', borderRadius: 10, overflow: 'hidden' }}>
              {listed.map((j, i) => (
                <div key={j.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 14px', borderTop: i ? '1px solid var(--border-soft)' : 'none', flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>
                      {KIND_LABEL[j.kind]} · {j.className ?? 'All classes'} · {j.termName}
                    </div>
                    <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>Requested {formatDate(j.createdAt)}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <JobStatus job={j} />
                    {j.status === 'done' && (
                      <button type="button" onClick={() => download(j)} disabled={downloading === j.id} style={quiet}>
                        <Download size={13} /> {downloading === j.id ? 'Downloading…' : 'Download'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {can('settings') && <PublishResults />}
      <style>{`@keyframes spin { to { transform: rotate(360deg); } } .spin { animation: spin 0.8s linear infinite; }`}</style>
    </div>
  )
}

/** Publishing a term's results: every student's report card made and kept for the parents' app. */
function PublishResults() {
  const [termId, setTermId] = useSelectedTerm()
  const [status, setStatus] = useState<ResultsPublication | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    if (!termId) return Promise.resolve()
    return api.getResultsPublication(termId).then(setStatus).catch(() => setStatus(null))
  }, [termId])
  useEffect(() => { void load() }, [load])

  const building = !!status?.job && busy(status.job)
  useEffect(() => {
    if (!building) return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [building, load])

  async function act(publish: boolean) {
    if (!publish && !confirm('Hide this term’s results from parents? Their report cards stay saved and come back if you publish again.')) return
    setError(''); setWorking(true)
    try {
      if (publish) await api.publishResults(termId)
      else await api.unpublishResults(termId)
      await load()
    } catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setWorking(false) }
  }

  return (
    <div style={card}>
      <div style={head}>
        <Megaphone size={16} color="var(--gold)" />
        <div>
          <div style={title}>Publish results to parents</div>
          <div style={sub}>Makes every student’s report card for the term, ready for parents to see in the parents’ app. If marks are corrected later, publish again: only parents of students whose results changed are told.</div>
        </div>
      </div>
      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end' }}>
          <div>
            <label style={label}>Term</label>
            <TermSelect value={termId} onChange={setTermId} style={{ ...select, width: 220 }} />
          </div>
          {status?.publishedAt
            ? <>
                <button type="button" onClick={() => act(true)} disabled={working || building} style={{ ...quiet, padding: '9px 14px' }}><RefreshCw size={13} /> Publish again (after changes)</button>
                <button type="button" onClick={() => act(false)} disabled={working || building} style={{ ...quiet, padding: '9px 14px', color: '#b91c1c' }}>Unpublish</button>
              </>
            : <button type="button" onClick={() => act(true)} disabled={working || building || !termId} style={{ ...primary, opacity: working ? 0.6 : 1 }}>{working ? 'Publishing…' : 'Publish results'}</button>}
        </div>
        {status && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', ...sub }}>
            {status.publishedAt
              ? <span style={{ color: '#15803d', fontWeight: 600 }}>Published {formatDate(status.publishedAt)} · {status.reportCards} report cards</span>
              : <span>Not published{status.reportCards ? ` (${status.reportCards} report cards from before are kept, hidden)` : ''}</span>}
            {status.publishedAt && !building && status.changedMarks > 0 && (
              <span style={{ color: '#92400e', fontWeight: 600 }}>
                {status.changedMarks} mark{status.changedMarks !== 1 ? 's have' : ' has'} changed since then. Parents see the published marks until you publish again.
              </span>
            )}
            {status.job && busy(status.job) && <JobStatus job={status.job} />}
            {status.job?.status === 'failed' && <JobStatus job={status.job} />}
          </div>
        )}
        {error && <div style={{ ...sub, color: '#b91c1c' }}>{error}</div>}
      </div>
    </div>
  )
}
