'use client'
// One form for a record, whether it is being added or edited: the pupil, parent
// and staff forms are made of these. The form checks itself with the rules in
// @sms/shared/people before anything is saved, online or not.
import { Fragment, useId, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Image from 'next/image'
import { ArrowLeft, Camera, Save, X } from 'lucide-react'
import { useController, useForm, type Control, type DefaultValues, type FieldErrors, type FieldPath, type FieldValues } from 'react-hook-form'
import type { Problems } from '@sms/shared/people'
import { useSync } from '@/lib/offline/use-sync'
import { readPhoto } from '@/lib/photo'
import { useLoad } from '@/lib/use-load'
import { errorMessage } from '@/lib/utils'

const text: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 13 }
const red: React.CSSProperties = { ...text, color: '#b91c1c' }

interface Page {
  /** The part of the app, e.g. "Students". */
  section: string
  title: string
  /** Where the arrow and Cancel go. */
  back: string
  /** Shown at the right of the header. */
  action?: React.ReactNode
}

export function PageShell({ section, title, back, action, children }: Page & { children: React.ReactNode }) {
  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Link href={back} aria-label="Back" style={{ width: 34, height: 34, borderRadius: 9, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)', textDecoration: 'none', flexShrink: 0 }}><ArrowLeft size={16} /></Link>
          <div>
            <div className="page-eyebrow"><div className="page-eyebrow-bar" /><span className="page-eyebrow-text">{section}</span></div>
            <h1 className="page-title" style={{ fontSize: 'clamp(18px,4vw,24px)' }}>{title}</h1>
          </div>
        </div>
        {action}
      </div>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px)', maxWidth: 680 }}>{children}</div>
    </div>
  )
}

const ErrorBox = ({ children }: { children: React.ReactNode }) => (
  <div role="alert" style={{ ...red, marginBottom: 16, padding: '12px 16px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca' }}>{children}</div>
)

/**
 * The form page. `start` is what the fields show at first (the record being
 * edited, or empty text), `check` finds what is wrong, and `save` saves a form
 * with nothing wrong and answers where to go next, or null if it wasn't saved
 * and `problem` says why. What `save` throws is shown above the form.
 */
export function RecordForm<Fields extends FieldValues>({ page, start, check, save, saveLabel, problem, unanswered = false, online = false, children }: {
  page: Page
  start: Fields
  check: (form: Fields) => Problems<Fields>
  save: (form: Fields) => Promise<string | null>
  saveLabel: string
  problem?: string
  /** The last try may have been saved: the form stays as it was sent (see useSendOnce). */
  unanswered?: boolean
  /** Saving this needs a connection. */
  online?: boolean
  children: (control: Control<Fields>) => React.ReactNode
}) {
  const router = useRouter()
  const { connection } = useSync()
  const { control, handleSubmit, getValues } = useForm<Fields>({
    defaultValues: start as DefaultValues<Fields>,
    resolver: (form) => {
      const problems = Object.entries(check(form)).map(([field, message]) => [field, { type: 'rule', message }])
      return problems.length > 0 ? { values: {}, errors: Object.fromEntries(problems) as FieldErrors<Fields> } : { values: form, errors: {} }
    },
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const busy = useRef(false)

  async function submit(form: Fields) {
    if (busy.current) return
    busy.current = true; setSaving(true); setError('')
    try {
      const next = await save(form)
      // Stays busy: the page is leaving, and another press would save it again.
      if (next !== null) { router.push(next); return }
    } catch (e: unknown) { setError(errorMessage(e)) }
    busy.current = false; setSaving(false)
  }

  const offline = online && connection === 'offline'
  const off = saving || offline
  const message = error || problem
  return (
    <PageShell {...page}>
      <form noValidate onSubmit={(e) => {
        // What was sent before is sent again as it was, so there is nothing to check.
        if (unanswered) { e.preventDefault(); void submit(getValues()) } else void handleSubmit(submit)(e)
      }}>
        {message && <ErrorBox>{message}</ErrorBox>}
        <fieldset disabled={unanswered} style={{ border: 'none', minWidth: 0 }}>{children(control)}</fieldset>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button type="submit" disabled={off} className="btn-primary" style={off ? { opacity: 0.6, cursor: 'not-allowed' } : undefined}>
            <Save size={15} /> {saving ? 'Saving…' : unanswered ? 'Try again' : saveLabel}
          </button>
          <Link href={page.back} className="btn-secondary">Cancel</Link>
          {offline && <span style={{ ...text, fontSize: 12, color: 'var(--text-secondary)' }}>Saving this needs a connection.</span>}
        </div>
      </form>
    </PageShell>
  )
}

/** A titled card of fields, side by side where there is room. */
export function FieldGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ padding: '13px 20px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'var(--font-heading)', fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>{title}</div>
      <div style={{ padding: 'clamp(16px,3vw,22px)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 16, alignItems: 'start' }}>{children}</div>
    </div>
  )
}

/** What a field gives its input or select. */
export interface FieldInput {
  name: string
  value: string
  onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => void
  onBlur: () => void
  ref: React.RefCallback<HTMLElement>
  className: string
  'aria-invalid': boolean
  'aria-describedby': string | undefined
}

/** A field with its label, and what is wrong with it underneath. */
export function Field<Fields extends FieldValues>({ control, name, label, required = false, wide = false, note, children }: {
  control: Control<Fields>
  name: FieldPath<Fields>
  label: string
  required?: boolean
  /** Takes the whole width of its card. */
  wide?: boolean
  note?: React.ReactNode
  children: (input: FieldInput) => React.ReactNode
}) {
  const { field: { value, onChange, onBlur, ref }, fieldState: { error } } = useController({ control, name })
  const about = useId()
  return (
    <div style={wide ? { gridColumn: '1 / -1' } : undefined}>
      <label>
        <span className="label">{label}{required && <span aria-hidden style={{ color: '#b91c1c', marginLeft: 2 }}>*</span>}</span>
        {children({ name, value, onChange, onBlur, ref, className: 'input', 'aria-invalid': !!error, 'aria-describedby': error || note ? about : undefined })}
      </label>
      {(error || note) && <p id={about} style={{ ...text, fontSize: 11, marginTop: 4, color: error ? '#b91c1c' : 'var(--text-secondary)' }}>{error?.message ?? note}</p>}
    </div>
  )
}

export interface Choice { value: string; label: string }

/**
 * The options of a drop-down. The record's `own` choice is always among them,
 * even when it is not on the list (any more) or the list can't be loaded, so
 * that the form shows it and saving keeps it.
 */
export function Options({ none, choices, own }: { none: string; choices: readonly Choice[]; own?: Choice | null }) {
  const all = own?.value && !choices.some((c) => c.value === own.value) ? [own, ...choices] : choices
  return <><option value="">{none}</option>{all.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</>
}

/** What a drop-down offers, loaded with the form. The rest of the form works without it. */
export function useChoices<T>(load: () => Promise<T[]>, choice: (item: T) => Choice): { choices: Choice[]; note?: string } {
  const [items, setItems] = useState<T[]>([])
  const [failed, setFailed] = useState(false)
  useLoad(() => load().then(setItems, () => setFailed(true)), [])
  return { choices: items.map(choice), note: failed ? 'The other choices could not be loaded.' : undefined }
}

/** Choosing, changing and removing a photo. */
export function PhotoField({ photo, onChange }: { photo: string | null; onChange: (photo: string | null) => void }) {
  const file = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')

  function choose(e: React.ChangeEvent<HTMLInputElement>) {
    const chosen = e.target.files?.[0]
    e.target.value = '' // so that the same file can be chosen again after removing it
    if (!chosen) return
    setError('')
    readPhoto(chosen).then(onChange, (err: unknown) => setError(errorMessage(err)))
  }

  const pick = () => file.current?.click()
  return (
    <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 16 }}>
      <button type="button" onClick={pick} aria-label="Choose a photo" style={{ width: 80, height: 80, borderRadius: '50%', border: '2px dashed var(--border)', background: 'var(--surface-2)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', overflow: 'hidden', flexShrink: 0 }}>
        {photo
          ? <Image src={photo} alt="Photo preview" width={80} height={80} unoptimized style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : <><Camera size={20} color="var(--text-muted)" /><span style={{ ...text, fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>Photo</span></>}
      </button>
      <div>
        <button type="button" onClick={pick} style={{ ...text, fontSize: 12, padding: '6px 14px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 7, cursor: 'pointer', color: 'var(--text-secondary)' }}>{photo ? 'Change Photo' : 'Upload Photo'}</button>
        {photo && <button type="button" onClick={() => { setError(''); onChange(null) }} aria-label="Remove the photo" title="Remove the photo" style={{ marginLeft: 8, padding: '6px 10px', background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626' }}><X size={13} /></button>}
        <p style={{ ...text, fontSize: 11, color: error ? '#b91c1c' : 'var(--text-muted)', marginTop: 4 }}>{error || 'Optional · JPG, PNG'}</p>
      </div>
      <input ref={file} type="file" accept="image/*" onChange={choose} aria-label="Photo" style={{ display: 'none' }} />
    </div>
  )
}

/**
 * Loads a record and opens its form. Without the record there is no form, so
 * what could not be shown can't be saved over with empty fields.
 */
export function OpenRecord<T>({ id, load, page, children }: { id: string; load: () => Promise<T>; page: Page; children: (record: T) => React.ReactNode }) {
  const [record, setRecord] = useState<T | null>(null)
  const [error, setError] = useState('')
  const { loading, reload } = useLoad(async () => {
    try { setRecord(await load()); setError('') }
    catch (e: unknown) { setRecord(null); setError(errorMessage(e)) }
  }, [id])

  if (!loading && record !== null) return <Fragment key={id}>{children(record)}</Fragment>
  return (
    <PageShell {...page}>
      {loading ? <div style={{ ...text, color: 'var(--text-muted)' }}>Loading…</div> : (
        <>
          <ErrorBox>{error}</ErrorBox>
          <button type="button" className="btn-secondary" onClick={() => void reload()}>Try again</button>
        </>
      )}
    </PageShell>
  )
}
