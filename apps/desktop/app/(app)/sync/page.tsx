'use client'
// Connection status and changes: what is waiting to be sent, and what needs
// review (a conflict with someone else's change, or a change the server
// refused or could not save).
import { useEffect, useState } from 'react'
import { RefreshCw, Wifi, WifiOff, AlertTriangle, Clock } from 'lucide-react'
import { api, Student } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { lastContactAt, probe } from '@/lib/offline/connection'
import {
  dismissReview, isUnrecordedPayment, keepAsCredit, pushChanges, recordHandedBack, resendForced, tryAgain, type Review,
} from '@/lib/offline/outbox'
import { useSync } from '@/lib/offline/use-sync'
import { errorMessage } from '@/lib/utils'

const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }
const head: React.CSSProperties = { padding: '13px 20px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }
const row: React.CSSProperties = { padding: '12px 20px', borderBottom: '1px solid var(--border-soft)', fontFamily: 'var(--font-body)', fontSize: 13 }
const btn: React.CSSProperties = { padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }

const time = (iso: string | null | undefined) => (iso ? `${formatDate(iso)} ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : 'never')
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : String(v))

function ConflictDetails({ review, names }: { review: Review; names: Map<string, string> }) {
  const items = (review.conflicts ?? []) as Record<string, unknown>[]
  return (
    <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.6 }}>
      {items.map((c, i) => {
        if (review.type === 'result.save') {
          const server = c.server as { ca: number; exam: number } | null
          const mine = c.mine as { ca: number; exam: number }
          return (
            <li key={i}>
              {names.get(String(c.studentId)) ?? 'A student'}: now CA {server ? `${server.ca}, exam ${server.exam}` : '(none)'};
              yours CA {mine.ca}, exam {mine.exam}
            </li>
          )
        }
        return <li key={i}>{String(c.field)}: now {show(c.server)}; yours {show(c.mine)}</li>
      })}
    </ul>
  )
}

/** Who a change left out, by name where anyone knows it, and why. */
function leftOutText(review: Review, names: Map<string, string>) {
  return (review.leftOut ?? []).map((p) => {
    const name = p.name ?? names.get(p.studentId)
    if (p.reason === 'moved') return `${name ?? 'A pupil'} (now in ${p.className ?? 'another class'})`
    return name ? `${name} (not on the school’s records)` : 'a pupil not on the school’s records'
  }).join(', ')
}

type Action = 'mine' | 'theirs' | 'ok' | 'again' | 'credit' | 'handedBack'

export default function SyncPage() {
  const sync = useSync()
  const [loaded, setLoaded] = useState(new Map<string, string>())
  const [working, setWorking] = useState('')
  const [problem, setProblem] = useState('')

  useEffect(() => {
    api.getStudents({ status: 'all' })
      .then((rows: Student[]) => setLoaded(new Map(rows.map((s) => [s.id, s.name]))))
      .catch(() => {})
  }, [])

  // Pupils whose admission is waiting are only named in their own change (or its refusal).
  const names = new Map(loaded)
  for (const c of [...sync.pending, ...sync.reviews]) {
    if (c.type === 'student.create' && typeof c.payload.id === 'string') names.set(c.payload.id, String(c.payload.name))
  }

  async function syncNow() {
    setWorking('sync')
    try { if (await probe()) await pushChanges() } finally { setWorking('') }
  }

  async function act(review: Review, action: Action) {
    setWorking(review.opId)
    setProblem('')
    try {
      if (action === 'mine') await resendForced(review)
      else if (action === 'again') await tryAgain(review)
      else if (action === 'credit') await keepAsCredit(review)
      else if (action === 'handedBack') await recordHandedBack(review)
      else await dismissReview(review.opId)
    } catch (e) {
      setProblem(errorMessage(e))
    } finally { setWorking('') }
  }

  const offline = sync.connection === 'offline'
  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(20px,4vw,26px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Connection & Changes</h1>
          <p style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            Everything is saved on this computer first, then sent. What is waiting goes by itself as soon as the server can be reached.
          </p>
        </div>
        <button onClick={syncNow} disabled={working !== ''} style={{ ...btn, display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 18px', background: 'var(--navy)', color: 'var(--gold-pale)', border: 'none' }}>
          <RefreshCw size={14} /> {working === 'sync' ? 'Checking…' : 'Sync now'}
        </button>
      </div>

      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ ...card, padding: '16px 20px', display: 'flex', alignItems: 'center', gap: 12, fontFamily: 'var(--font-body)', fontSize: 13 }}>
          {offline ? <WifiOff size={18} color="#b91c1c" /> : <Wifi size={18} color="#15803d" />}
          <div>
            <div style={{ fontWeight: 700, color: 'var(--navy)' }}>{offline ? 'Offline' : 'Online'}{sync.pushing ? ' · syncing…' : ''}</div>
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
              Server last reached {time(lastContactAt() ? new Date(lastContactAt()!).toISOString() : null)} · last sync {time(sync.lastSyncAt)}
            </div>
          </div>
        </div>

        {sync.readOnly && (
          <div style={{ ...card, padding: '14px 20px', background: '#fef2f2', borderColor: '#fecaca', color: '#b91c1c', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600 }}>
            Offline for more than 7 days: changes are paused until this computer reaches the server.
          </div>
        )}

        <div style={card}>
          <div style={{ ...head, display: 'flex', alignItems: 'center', gap: 8 }}><AlertTriangle size={15} color="#d97706" /> Needs review ({sync.reviews.length})</div>
          {problem && <div style={{ ...row, color: '#b91c1c' }}>{problem}</div>}
          {sync.reviews.length === 0 && <div style={{ ...row, color: 'var(--text-muted)', borderBottom: 'none' }}>Nothing to review.</div>}
          {sync.reviews.map((r) => {
            const payment = isUnrecordedPayment(r)
            const who = leftOutText(r, names)
            return (
              <div key={r.opId} style={row}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 600, color: 'var(--navy)' }}>{r.label}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Made {time(r.madeAt)}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {r.status === 'conflict' ? (
                      <>
                        <button onClick={() => act(r, 'mine')} disabled={working !== '' || sync.readOnly} style={btn} title="Overwrite the current version with yours">Use mine</button>
                        <button onClick={() => act(r, 'theirs')} disabled={working !== ''} style={btn} title="Keep the current version and drop yours">Keep theirs</button>
                      </>
                    ) : r.status === 'partial' ? (
                      <button onClick={() => act(r, 'ok')} disabled={working !== ''} style={btn}>OK</button>
                    ) : (
                      <>
                        {r.status === 'failed' && <button onClick={() => act(r, 'again')} disabled={working !== '' || sync.readOnly} style={btn} title="Send it again">Try again</button>}
                        {payment && r.status === 'rejected' && (
                          <button onClick={() => act(r, 'credit')} disabled={working !== '' || sync.readOnly} style={btn} title="Record the payment again on no bill, as credit on the pupil’s account">Keep as credit for {names.get(String(r.payload.studentId)) ?? 'the pupil'}</button>
                        )}
                        {payment
                          ? <button onClick={() => act(r, 'handedBack')} disabled={working !== '' || sync.readOnly} style={btn} title="Record that the money was given back to the payer">It was handed back</button>
                          : <button onClick={() => act(r, 'theirs')} disabled={working !== ''} style={btn}>Dismiss</button>}
                      </>
                    )}
                  </div>
                </div>
                {r.status === 'conflict' && (
                  <>
                    <div style={{ marginTop: 6, fontSize: 12, color: '#b45309' }}>Someone else changed this meanwhile. The parts below were not saved:</div>
                    <ConflictDetails review={r} names={names} />
                  </>
                )}
                {r.status === 'partial' && (
                  <div style={{ marginTop: 6, fontSize: 12, color: '#b45309' }}>Saved for everyone else. Not saved for {who}.</div>
                )}
                {(r.status === 'rejected' || r.status === 'failed') && (
                  <div style={{ marginTop: 6, fontSize: 12, color: '#b91c1c' }}>
                    {r.status === 'failed' ? 'Not saved: the server went wrong on it three times.' : `Not saved: ${r.error?.message ?? 'refused by the server'}${who ? ` (${who})` : ''}`}
                    {payment && <span style={{ display: 'block', color: 'var(--text-secondary)', marginTop: 2 }}>This payment was received, so it can’t just be dismissed{r.status === 'rejected' ? ': say what happened to it' : ''}.</span>}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div style={card}>
          <div style={{ ...head, display: 'flex', alignItems: 'center', gap: 8 }}><Clock size={15} color="var(--gold)" /> Waiting to be sent ({sync.pending.length})</div>
          {sync.pending.length === 0 && <div style={{ ...row, color: 'var(--text-muted)', borderBottom: 'none' }}>Everything has been sent.</div>}
          {sync.pending.map((c) => (
            <div key={c.opId} style={{ ...row, display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ color: 'var(--navy)', fontWeight: 600 }}>{c.label}</span>
              <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{c.sentAt ? 'sent, waiting for the server’s answer' : time(c.madeAt)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
