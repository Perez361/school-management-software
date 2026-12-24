'use client'
// Two people changed the same thing: choosing which version stays, one part at
// a time or all at once. Used on the Changes screen, and over the form right
// after saving (useConflictDialog).
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Image from 'next/image'
import { api } from '@/lib/api'
import { formatDate, titleCase } from '@/lib/format'
import { conflictKey, type Conflict, type Score } from '@/lib/offline/conflicts'
import { decide, onConflict, type Review, type Saved } from '@/lib/offline/outbox'
import { useSync } from '@/lib/offline/use-sync'
import { errorMessage } from '@/lib/utils'

const FIELDS: Record<string, string> = {
  name: 'Name', gender: 'Gender', dateOfBirth: 'Date of birth', classId: 'Class', parentId: 'Parent / guardian',
  phone: 'Phone', email: 'Email', address: 'Address', photoUrl: 'Photo', status: 'Status',
  admittedOn: 'Admitted on', studentNo: 'Student ID', leftOn: 'Last day', leavingNote: 'Note about leaving',
}

type Names = { students: Map<string, string>; classes: Map<string, string>; parents: Map<string, string> }
const byId = (rows: { id: string; name: string }[]) => new Map(rows.map((r) => [r.id, r.name]))

function useNames(conflicts: Conflict[]): Names {
  const [names, setNames] = useState<Names>({ students: new Map(), classes: new Map(), parents: new Map() })
  const has = (field: string) => conflicts.some((c) => 'field' in c && c.field === field)
  const needs = { students: conflicts.some((c) => 'studentId' in c), classes: has('classId'), parents: has('parentId') }
  const { students, classes, parents } = needs
  useEffect(() => {
    if (students) api.getStudents({ status: 'all' }).then((r) => setNames((n) => ({ ...n, students: byId(r) }))).catch(() => {})
    if (classes) api.getClasses().then((r) => setNames((n) => ({ ...n, classes: byId(r) }))).catch(() => {})
    if (parents) api.getParents().then((r) => setNames((n) => ({ ...n, parents: byId(r) }))).catch(() => {})
  }, [students, classes, parents])
  return names
}

function Value({ field, value, names }: { field?: string; value: unknown; names: Names }) {
  if (!field) {
    const score = value as Score | null | undefined
    return <>{score ? `exam ${score.exam}` : 'no score'}</>
  }
  if (value === null || value === undefined || value === '') {
    return <em>{field === 'photoUrl' ? 'no photo' : field === 'parentId' ? 'no parent linked' : 'empty'}</em>
  }
  const text = String(value)
  if (field === 'photoUrl') return <Image src={text} alt="Photo" width={56} height={56} unoptimized style={{ borderRadius: 8, objectFit: 'cover', verticalAlign: 'middle' }} />
  if (field === 'classId') return <>{names.classes.get(text) ?? 'another class'}</>
  if (field === 'parentId') return <>{names.parents.get(text) ?? 'another parent'}</>
  if (field === 'dateOfBirth' || field === 'admittedOn' || field === 'leftOn') return <>{formatDate(text)}</>
  if (field === 'status' && text === 'active') return <>At the school</>
  if (field === 'gender' || field === 'status') return <>{titleCase(text)}</>
  return <>{text}</>
}

type Side = 'mine' | 'theirs'
const button: React.CSSProperties = { padding: '7px 13px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }

export function ConflictChoices({ review, onDecided, onLater }: {
  review: Review
  onDecided?: (saved: Saved) => void
  /** Leaves it in "Needs review". Without it, there is no such button. */
  onLater?: () => void
}) {
  const conflicts = useMemo(() => review.conflicts ?? [], [review])
  const names = useNames(conflicts)
  const { readOnly } = useSync()
  const [chosen, setChosen] = useState<Record<string, Side>>({})
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState('')

  const all = (side: Side) => setChosen(Object.fromEntries(conflicts.map((c) => [conflictKey(c), side])))
  const complete = conflicts.every((c) => chosen[conflictKey(c)])

  async function save() {
    setWorking(true); setProblem('')
    try {
      const mine = new Set(Object.keys(chosen).filter((key) => chosen[key] === 'mine'))
      const saved = await decide(review, mine) // not inside onDecided?.(…): without an onDecided it would be skipped
      onDecided?.(saved)
    } catch (e) {
      setProblem(errorMessage(e))
    } finally { setWorking(false) }
  }

  return (
    <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)' }}>
      {conflicts.length > 1 && (
        <div style={{ display: 'flex', gap: 6, margin: '8px 0' }}>
          <button type="button" onClick={() => all('theirs')} disabled={working} style={button}>Keep all theirs</button>
          <button type="button" onClick={() => all('mine')} disabled={working} style={button}>Use all mine</button>
        </div>
      )}
      <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
        {conflicts.map((c) => {
          const key = conflictKey(c)
          const field = 'field' in c ? c.field : undefined
          const title = field ? FIELDS[field] ?? field : names.students.get(key) ?? 'A pupil'
          return (
            <fieldset key={key} disabled={working} style={{ border: 'none', borderTop: '1px solid var(--border-soft)', margin: 0, padding: '10px 0' }}>
              <legend style={{ float: 'left', width: '100%', padding: 0, marginBottom: 6, fontWeight: 700, color: 'var(--navy)' }}>{title}</legend>
              <div style={{ clear: 'both', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 8 }}>
                {(['theirs', 'mine'] as const).map((side) => (
                  <label key={side} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 11px', borderRadius: 8, cursor: 'pointer', border: `1.5px solid ${chosen[key] === side ? 'var(--navy)' : 'var(--border)'}`, background: 'var(--surface-2)', overflowWrap: 'anywhere' }}>
                    <input type="radio" name={`${review.opId}-${key}`} checked={chosen[key] === side} onChange={() => setChosen((now) => ({ ...now, [key]: side }))} />
                    <span>
                      <span style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)' }}>{side === 'theirs' ? 'Keep theirs' : 'Use mine'}</span>
                      <Value field={field} value={side === 'theirs' ? c.server : c.mine} names={names} />
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )
        })}
      </div>
      {problem && <div role="alert" style={{ color: '#b91c1c', fontSize: 12, margin: '6px 0' }}>{problem}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <button type="button" onClick={save} disabled={!complete || working || readOnly} style={{ ...button, border: 'none', background: complete && !working ? 'var(--navy)' : 'var(--surface-2)', color: complete && !working ? 'var(--gold-pale)' : 'var(--text-muted)', cursor: complete && !working ? 'pointer' : 'not-allowed' }}>
          {working ? 'Saving…' : conflicts.length > 1 ? 'Save choices' : 'Save choice'}
        </button>
        {onLater && <button type="button" onClick={onLater} disabled={working} style={button}>Decide later</button>}
      </div>
    </div>
  )
}

interface Asked { review: Review; answer: (saved: Saved | null) => void }

function Dialog({ review, answer, hidden }: Asked & { hidden: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { if (!hidden) box.current?.focus() }, [hidden])
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 2000, padding: 16, background: 'rgba(0,0,0,0.5)', display: hidden ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={`conflict-${review.opId}`} tabIndex={-1} onKeyDown={(e) => { if (e.key === 'Escape') answer(null) }}
        style={{ width: '100%', maxWidth: 520, background: 'var(--surface)', borderRadius: 16, padding: '20px 22px', outline: 'none', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}>
        <h2 id={`conflict-${review.opId}`} style={{ fontFamily: 'var(--font-heading)', fontSize: 17, fontWeight: 700, color: 'var(--navy)' }}>Someone else changed this too</h2>
        <p style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-secondary)', margin: '4px 0 6px' }}>
          {review.label}. Everything else is saved. Which version should stay?
        </p>
        <ConflictChoices review={review} onDecided={answer} onLater={() => answer(null)} />
      </div>
    </div>
  )
}

/** Asks whoever is at a form about a conflict, over whichever screen is open. `asking`: the changes being asked about. */
export function useConflictDialog() {
  const [asked, setAsked] = useState<Asked[]>([])
  useEffect(() => onConflict((review) => new Promise((resolve) => {
    const answer = (saved: Saved | null) => {
      setAsked((list) => list.filter((a) => a.review.opId !== review.opId))
      resolve(saved)
    }
    setAsked((list) => [...list, { review, answer }])
  })), [])
  return {
    asking: new Set(asked.map((a) => a.review.opId)),
    // Their choice can meet yet another change: that one is then asked about first.
    dialog: asked.length > 0 && createPortal(asked.map((a, i) => <Dialog key={a.review.opId} {...a} hidden={i < asked.length - 1} />), document.body),
  }
}
