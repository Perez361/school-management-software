'use client'
// Connection status and changes made offline: what is waiting to be sent, and
// what the server flagged for review (a conflict with someone else's change,
// or a change it refused).
import { useEffect, useState } from 'react'
import { RefreshCw, Wifi, WifiOff, AlertTriangle, Clock } from 'lucide-react'
import { api, Student } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { lastContactAt, probe } from '@/lib/offline/connection'
import { dismissReview, pushChanges, resendForced, type Review } from '@/lib/offline/outbox'
import { useSync } from '@/lib/offline/use-sync'

const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }
const head: React.CSSProperties = { padding: '13px 20px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'Georgia, serif', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }
const row: React.CSSProperties = { padding: '12px 20px', borderBottom: '1px solid var(--border-soft)', fontFamily: 'system-ui', fontSize: 13 }
const btn: React.CSSProperties = { padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', fontFamily: 'system-ui', fontSize: 12, fontWeight: 600, cursor: 'pointer' }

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

export default function SyncPage() {
  const sync = useSync()
  const [names, setNames] = useState(new Map<string, string>())
  const [working, setWorking] = useState('')

  useEffect(() => {
    api.getStudents({ status: 'all' })
      .then((rows: Student[]) => setNames(new Map(rows.map((s) => [s.id, s.name]))))
      .catch(() => {})
  }, [])

  async function syncNow() {
    setWorking('sync')
    try { if (await probe()) await pushChanges() } finally { setWorking('') }
  }

  async function act(review: Review, action: 'mine' | 'theirs') {
    setWorking(review.opId)
    try {
      if (action === 'mine') await resendForced(review)
      else await dismissReview(review.opId)
    } finally { setWorking('') }
  }

  const offline = sync.connection === 'offline'
  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontFamily: 'Georgia, serif', fontSize: 'clamp(20px,4vw,26px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Connection & Changes</h1>
          <p style={{ fontFamily: 'system-ui', fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            Work saved while offline is sent automatically when the connection returns.
          </p>
        </div>
        <button onClick={syncNow} disabled={working !== ''} style={{ ...btn, display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 18px', background: 'var(--navy)', color: 'var(--gold-pale)', border: 'none' }}>
          <RefreshCw size={14} /> {working === 'sync' ? 'Checking…' : 'Sync now'}
        </button>
      </div>

      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ ...card, padding: '16px 20px', display: 'flex', alignItems: 'center', gap: 12, fontFamily: 'system-ui', fontSize: 13 }}>
          {offline ? <WifiOff size={18} color="#b91c1c" /> : <Wifi size={18} color="#15803d" />}
          <div>
            <div style={{ fontWeight: 700, color: 'var(--navy)' }}>{offline ? 'Offline' : 'Online'}{sync.pushing ? ' · syncing…' : ''}</div>
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
              Server last reached {time(lastContactAt() ? new Date(lastContactAt()!).toISOString() : null)} · last sync {time(sync.lastSyncAt)}
            </div>
          </div>
        </div>

        {sync.readOnly && (
          <div style={{ ...card, padding: '14px 20px', background: '#fef2f2', borderColor: '#fecaca', color: '#b91c1c', fontFamily: 'system-ui', fontSize: 13, fontWeight: 600 }}>
            Offline for more than 7 days: changes are paused until this computer reaches the server.
          </div>
        )}

        <div style={card}>
          <div style={{ ...head, display: 'flex', alignItems: 'center', gap: 8 }}><AlertTriangle size={15} color="#d97706" /> Needs review ({sync.reviews.length})</div>
          {sync.reviews.length === 0 && <div style={{ ...row, color: 'var(--text-muted)', borderBottom: 'none' }}>Nothing to review.</div>}
          {sync.reviews.map((r) => (
            <div key={r.opId} style={row}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 600, color: 'var(--navy)' }}>{r.label}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Made {time(r.madeAt)}</div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {r.status === 'conflict' ? (
                    <>
                      <button onClick={() => act(r, 'mine')} disabled={working !== '' || sync.readOnly} style={btn} title="Overwrite the current version with yours">Use mine</button>
                      <button onClick={() => act(r, 'theirs')} disabled={working !== ''} style={btn} title="Keep the current version and drop yours">Keep theirs</button>
                    </>
                  ) : (
                    <button onClick={() => act(r, 'theirs')} disabled={working !== ''} style={btn}>Dismiss</button>
                  )}
                </div>
              </div>
              {r.status === 'conflict'
                ? <>
                    <div style={{ marginTop: 6, fontSize: 12, color: '#b45309' }}>Someone changed this on another computer while you were offline. The parts below were not saved:</div>
                    <ConflictDetails review={r} names={names} />
                  </>
                : <div style={{ marginTop: 6, fontSize: 12, color: '#b91c1c' }}>Not saved: {r.error?.message ?? 'refused by the server'}</div>}
            </div>
          ))}
        </div>

        <div style={card}>
          <div style={{ ...head, display: 'flex', alignItems: 'center', gap: 8 }}><Clock size={15} color="var(--gold)" /> Waiting to be sent ({sync.pending.length})</div>
          {sync.pending.length === 0 && <div style={{ ...row, color: 'var(--text-muted)', borderBottom: 'none' }}>Everything has been sent.</div>}
          {sync.pending.map((c) => (
            <div key={c.opId} style={{ ...row, display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ color: 'var(--navy)', fontWeight: 600 }}>{c.label}</span>
              <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{time(c.madeAt)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
