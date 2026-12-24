'use client'
// A pupil's class and whether they are at the school: changing class, marking
// them as left, and bringing them back. Works offline, like every other edit.
import { useState } from 'react'
import { ArrowRightLeft, CheckCircle2, LogOut, Undo2 } from 'lucide-react'
import { checkLeaving, leftMark, LIMITS, WAYS_TO_LEAVE, type LeavingFields } from '@sms/shared/people'
import { button, field, label, note, small } from '@/components/fee-form-styles'
import { api, type Class, type Student } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { formatDate, formatMoney, today } from '@/lib/format'
import { tidyName, errorMessage } from '@/lib/utils'

type Action = 'class' | 'left' | 'back'
interface Fees { owedMinor: number; creditMinor: number }

const pill: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, padding: '3px 10px', borderRadius: 20 }
const link: React.CSSProperties = { ...small, display: 'inline-flex', alignItems: 'center', gap: 4, borderRadius: 20, color: 'var(--navy)' }
const HOW: Record<string, string> = { transferred: 'Transferred to another school', withdrawn: 'Withdrawn' }

/** What the school should know about their fees before they go. */
function Money({ fees }: { fees: Fees | null }) {
  if (!fees) return <p style={note()}>What they owe can’t be shown on this computer right now. Their bills stay as they are.</p>
  if (fees.owedMinor === 0 && fees.creditMinor === 0) return <p style={note()}>They owe nothing.</p>
  return (
    <div style={{ padding: '10px 12px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', display: 'flex', flexDirection: 'column', gap: 4 }}>
      {fees.owedMinor > 0 && <p style={{ ...note(), color: '#92400e' }}><strong>They owe {formatMoney(fees.owedMinor)}.</strong> The bills stay owed, and can still be paid here or online.</p>}
      {fees.creditMinor > 0 && <p style={{ ...note(), color: '#92400e' }}><strong>They have {formatMoney(fees.creditMinor)} in credit.</strong> You can give it back under Credit.</p>}
    </div>
  )
}

/** `fees` is null when they can't be shown. `onChange` gets the pupil as they are after the change. */
export function Enrolment({ student, classes, fees, onChange }: {
  student: Student
  classes: Class[]
  fees: Fees | null
  onChange: (student: Student) => void
}) {
  const { can } = useAuth()
  const [open, setOpen] = useState<Action | null>(null)
  const [classId, setClassId] = useState('')
  const [leaving, setLeaving] = useState<LeavingFields>({ status: '', leftOn: '', leavingNote: '' })
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const mark = leftMark(student.status)
  const problems = checkLeaving(leaving, today())

  function start(action: Action) {
    setOpen(action); setTried(false); setError(''); setDone('')
    setClassId(action === 'back' && classes.some((c) => c.id === student.classId) ? student.classId : '')
    setLeaving({ status: '', leftOn: today(), leavingNote: '' })
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setTried(true)
    if (open === 'left' ? Object.keys(problems).length > 0 : !classId) return
    setSaving(true); setError('')
    try {
      onChange(await api.updateStudent(student,
        open === 'left' ? { status: leaving.status as Student['status'], leftOn: leaving.leftOn, leavingNote: leaving.leavingNote.trim() || null }
          : open === 'back' ? { status: 'active', classId, leftOn: null, leavingNote: null }
            : { classId }))
      setDone(open === 'left' ? 'Marked as left' : open === 'back' ? 'Back at the school' : 'Class changed')
      setOpen(null)
    } catch (err: unknown) {
      // The panel stays open, so the problem can be fixed and tried again.
      setError(errorMessage(err))
    } finally { setSaving(false) }
  }

  const wrong = (text: string | undefined) => tried && text && <p style={{ ...note(true), fontSize: 11, marginTop: 4 }}>{text}</p>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
        <span style={{ ...pill, background: 'rgba(139,26,26,0.07)', color: 'var(--navy)' }}>{student.className}</span>
        {mark && <span className="badge badge-amber">{mark}</span>}
        {done && <span role="status" style={{ ...pill, color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: 4 }}><CheckCircle2 size={12} /> {done}</span>}
      </div>
      {mark && (
        <div style={{ ...note(), textAlign: 'center' }}>
          {[HOW[student.status], student.leftOn && `last day ${formatDate(student.leftOn)}`].filter(Boolean).join(' · ').replace(/^l/, 'L')}
          {student.leavingNote && <div>{student.leavingNote}</div>}
        </div>
      )}
      {can('students:write') && !open && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
          {mark
            ? <button type="button" onClick={() => start('back')} style={link}><Undo2 size={11} /> Bring back</button>
            : (
              <>
                <button type="button" onClick={() => start('class')} style={link}><ArrowRightLeft size={11} /> Change class</button>
                <button type="button" onClick={() => start('left')} style={link}><LogOut size={11} /> Student left</button>
              </>
            )}
        </div>
      )}
      {open && (
        <form noValidate onSubmit={save} aria-label={open === 'left' ? 'Student left' : open === 'back' ? 'Bring back' : 'Change class'}
          style={{ width: '100%', textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px', background: 'var(--cream)', border: '1px solid var(--border-soft)', borderRadius: 10 }}>
          {open === 'left' ? (
            <>
              <Money fees={fees} />
              <label><span style={label}>How they left</span>
                <select value={leaving.status} onChange={(e) => setLeaving({ ...leaving, status: e.target.value })} style={field}>
                  <option value="">Choose</option>
                  {WAYS_TO_LEAVE.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
                </select>
                {wrong(problems.status)}
              </label>
              <label><span style={label}>Last day</span>
                <input type="date" max={today()} value={leaving.leftOn} onChange={(e) => setLeaving({ ...leaving, leftOn: e.target.value })} style={field} />
                {wrong(problems.leftOn)}
              </label>
              <label><span style={label}>Note (optional)</span>
                <input value={leaving.leavingNote} maxLength={LIMITS.leavingNote.max} onChange={(e) => setLeaving({ ...leaving, leavingNote: e.target.value })} placeholder="e.g. Moved to Kumasi" style={field} />
              </label>
              <p style={note()}>{tidyName(student.name)} comes off class lists, registers, mark sheets and billing. All records stay, and you can bring them back.</p>
            </>
          ) : (
            <label><span style={label}>{open === 'back' ? 'Class they come back to' : 'New class'}</span>
              <select value={classId} onChange={(e) => setClassId(e.target.value)} style={field}>
                <option value="">Select class</option>
                {classes.filter((c) => open === 'back' || c.id !== student.classId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              {wrong(classId ? undefined : 'Choose the class')}
            </label>
          )}
          {error && <p role="alert" style={note(true)}>{error}</p>}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" disabled={saving} style={button(true, saving)}>{saving ? 'Saving…' : open === 'left' ? 'Mark as left' : open === 'back' ? 'Bring back' : 'Change class'}</button>
            <button type="button" onClick={() => setOpen(null)} disabled={saving} style={button(false, saving)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  )
}
