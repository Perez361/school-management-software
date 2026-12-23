'use client'
// Notices to parents: PTA meetings, events, emergencies (administrators).
// Each notice appears in the parents' app with a push notification;
// emergencies are also sent by SMS so parents without the app get them.
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CalendarDays, Megaphone, Send, Users } from 'lucide-react'
import { api, type Class, type Notice } from '@/lib/api'
import { formatDate } from '@/lib/format'
import RoleGuard from '@/components/RoleGuard'

const KINDS: { value: Notice['kind']; label: string; hint: string }[] = [
  { value: 'general', label: 'General notice', hint: 'Information for parents.' },
  { value: 'pta', label: 'PTA meeting', hint: 'A meeting parents are invited to.' },
  { value: 'event', label: 'Event', hint: 'Sports day, open day, trips…' },
  { value: 'emergency', label: 'Emergency', hint: 'Also sent by SMS to every parent’s phone.' },
]
const KIND_STYLE: Record<Notice['kind'], { color: string; bg: string }> = {
  general: { color: 'var(--navy)', bg: 'var(--surface-2)' },
  pta: { color: '#1d4ed8', bg: 'rgba(29,78,216,0.08)' },
  event: { color: '#15803d', bg: 'rgba(22,163,74,0.08)' },
  emergency: { color: '#b91c1c', bg: 'rgba(185,28,28,0.08)' },
}

const label: React.CSSProperties = { display: 'block', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }
const input: React.CSSProperties = { width: '100%', padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box' }
const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }
const small: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }

export default function NoticesPage() {
  const [classes, setClasses] = useState<Class[]>([])
  const [notices, setNotices] = useState<Notice[]>([])
  const [kind, setKind] = useState<Notice['kind']>('general')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [classId, setClassId] = useState('')
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(() => api.getNotices().then(setNotices).catch(() => {}), [])
  useEffect(() => {
    void load()
    api.getClasses().then(setClasses).catch(() => {})
  }, [load])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    setError(''); setResult('')
    if (!title.trim() || !body.trim()) { setError('Write a title and the message.'); return }
    const audience = classId ? classes.find((c) => c.id === classId)?.name ?? 'one class' : 'every parent in the school'
    if (kind === 'emergency' && !confirm(`Send this EMERGENCY to ${audience}? It also goes out by SMS to every parent's phone.`)) return
    setSending(true)
    try {
      const sent = await api.sendNotice({ kind, title: title.trim(), body: body.trim(), classId: classId || null })
      const parts = [`Sent to the parents of ${sent.parentsReached} student${sent.parentsReached === 1 ? '' : 's'}.`]
      parts.push(sent.pushSent ? `${sent.pushSent} phone${sent.pushSent === 1 ? '' : 's'} notified in the app.` : 'No parent has the app on their phone yet; they will see it when they sign in.')
      if (kind === 'emergency') {
        parts.push(sent.smsAvailable ? `SMS sent to ${sent.smsSent} number${sent.smsSent === 1 ? '' : 's'}${sent.smsFailed ? ` (${sent.smsFailed} failed)` : ''}.` : 'SMS is not set up yet, so no text messages went out.')
      }
      setResult(parts.join(' '))
      setTitle(''); setBody(''); setKind('general'); setClassId('')
      await load()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }

  return (
    <RoleGuard feature="notices">
      <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
        <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}><div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} /><span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Administration</span></div>
          <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(20px,4vw,26px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Notices to parents</h1>
          <p style={{ ...small, marginTop: 5 }}>PTA meetings, events and emergencies. Parents see them in the parents’ app; emergencies also go out by SMS.</p>
        </div>

        <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <form onSubmit={send} style={card}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', display: 'flex', alignItems: 'center', gap: 10 }}>
              <Megaphone size={16} color="var(--gold)" />
              <span style={{ fontFamily: 'var(--font-heading)', fontSize: 15, fontWeight: 700, color: 'var(--navy)' }}>New notice</span>
            </div>
            <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 14 }}>
                <div>
                  <label style={label}>Kind</label>
                  <select value={kind} onChange={(e) => setKind(e.target.value as Notice['kind'])} style={{ ...input, cursor: 'pointer', borderColor: kind === 'emergency' ? '#fca5a5' : 'var(--border)' }}>
                    {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                  </select>
                  <div style={{ ...small, fontSize: 11, marginTop: 4, color: kind === 'emergency' ? '#b91c1c' : 'var(--text-muted)' }}>{KINDS.find((k) => k.value === kind)?.hint}</div>
                </div>
                <div>
                  <label style={label}>Send to</label>
                  <select value={classId} onChange={(e) => setClassId(e.target.value)} style={{ ...input, cursor: 'pointer' }}>
                    <option value="">Every parent in the school</option>
                    {classes.map((c) => <option key={c.id} value={c.id}>Parents of {c.name}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label style={label}>Title</label>
                <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} style={input} placeholder={kind === 'pta' ? 'e.g. PTA meeting on Saturday' : 'e.g. School closes early on Friday'} />
              </div>
              <div>
                <label style={label}>Message</label>
                <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} rows={5} style={{ ...input, resize: 'vertical', fontFamily: 'var(--font-body)' }} placeholder="What parents need to know: date, time, place…" />
                <div style={{ ...small, fontSize: 11, color: 'var(--text-muted)', textAlign: 'right' }}>{body.length} / 2000{kind === 'emergency' && body.length > 300 ? ' · long SMS cost more' : ''}</div>
              </div>
              {error && <div style={{ ...small, color: '#b91c1c' }}>{error}</div>}
              {result && <div style={{ ...small, color: '#15803d', fontWeight: 600 }}>{result}</div>}
              <div>
                <button type="submit" disabled={sending} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 20px', background: kind === 'emergency' ? '#b91c1c' : 'var(--navy)', color: '#fff', border: 'none', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: sending ? 'wait' : 'pointer', opacity: sending ? 0.7 : 1 }}>
                  {kind === 'emergency' ? <AlertTriangle size={15} /> : <Send size={15} />} {sending ? 'Sending…' : kind === 'emergency' ? 'Send emergency' : 'Send notice'}
                </button>
              </div>
            </div>
          </form>

          <div style={card}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-soft)', fontFamily: 'var(--font-heading)', fontSize: 15, fontWeight: 700, color: 'var(--navy)' }}>Sent notices</div>
            {notices.length === 0
              ? <div style={{ padding: 20, ...small }}>No notices sent yet.</div>
              : notices.map((n, i) => (
                <div key={n.id} style={{ padding: '14px 20px', borderTop: i ? '1px solid var(--border-soft)' : 'none' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                    <span style={{ fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', padding: '2px 8px', borderRadius: 20, color: KIND_STYLE[n.kind].color, background: KIND_STYLE[n.kind].bg }}>
                      {KINDS.find((k) => k.value === n.kind)?.label}
                    </span>
                    <span style={{ fontFamily: 'var(--font-body)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>{n.title}</span>
                  </div>
                  <div style={{ ...small, whiteSpace: 'pre-wrap', color: 'var(--text-primary)' }}>{n.body}</div>
                  <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 6, fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><CalendarDays size={12} /> {formatDate(n.createdAt)}{n.sentByName ? ` · ${n.sentByName}` : ''}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Users size={12} /> {n.className ? `Parents of ${n.className}` : 'Whole school'}</span>
                    <span>{n.pushSent} app notification{n.pushSent === 1 ? '' : 's'}</span>
                    {n.kind === 'emergency' && <span>{n.smsSent} SMS{n.smsFailed ? ` · ${n.smsFailed} not sent` : ''}</span>}
                  </div>
                </div>
              ))}
          </div>
        </div>
      </div>
    </RoleGuard>
  )
}
