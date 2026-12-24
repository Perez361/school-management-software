'use client'
// Adding and editing a pupil.
import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Trash2, UserPlus } from 'lucide-react'
import { checkPupil, LIMITS, studentNumber, tidyName, type PupilFields } from '@sms/shared/people'
import { api, type Student } from '@/lib/api'
import { today } from '@/lib/format'
import { PENDING_NUMBER } from '@/lib/offline/overlay'
import { useLoad } from '@/lib/use-load'
import { errorMessage } from '@/lib/utils'
import { Field, FieldGroup, Options, PhotoField, RecordForm, useChoices } from '@/components/RecordForm'

const NewEnrollment = () => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(139,26,26,0.07)', border: '1px solid rgba(139,26,26,0.15)', borderRadius: 9, padding: '8px 14px' }}>
    <UserPlus size={14} color="var(--gold)" />
    <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--navy)', fontWeight: 600 }}>New enrollment</span>
  </div>
)

function DeleteStudent({ id, onError }: { id: string; onError: (message: string) => void }) {
  const router = useRouter()
  const [deleting, setDeleting] = useState(false)
  async function remove() {
    if (!confirm('Are you sure you want to delete this student? This cannot be undone.')) return
    setDeleting(true); onError('')
    try { await api.deleteStudent(id); router.push('/students') }
    catch (e: unknown) { onError(errorMessage(e)); setDeleting(false) }
  }
  return <button type="button" onClick={remove} disabled={deleting} className="btn-danger"><Trash2 size={14} /> {deleting ? 'Deleting…' : 'Delete Student'}</button>
}

/** `shown` is the pupil being edited, as they are when the form opens. Without it a new pupil is added. */
export default function StudentForm({ shown }: { shown?: Student }) {
  const [photo, setPhoto] = useState(shown?.photoUrl ?? null)
  const [problem, setProblem] = useState('')
  const classes = useChoices(api.getClasses, (c) => ({ value: c.id, label: c.name }))
  const parents = useChoices(api.getParents, (p) => ({ value: p.id, label: p.name }))
  // Everyone who ever had an ID keeps it, those who left included. When the list
  // can't be loaded, the server still refuses an ID that someone has.
  const [holders, setHolders] = useState<ReadonlyMap<string, string>>(new Map())
  // A list that arrives once saving has begun may have this very pupil on it.
  const begun = useRef(false)
  useLoad(() => api.getStudents({ status: 'all' }).then((all) => !begun.current &&
    setHolders(new Map(all.filter((s) => s.id !== shown?.id && s.studentNo !== PENDING_NUMBER).map((s) => [studentNumber(s.studentNo), tidyName(s.name)])))), [])
  // A pupil added offline gets theirs when the server hears of them.
  const ownNumber = shown && shown.studentNo !== PENDING_NUMBER ? shown.studentNo : ''
  const back = shown ? `/students/detail?id=${shown.id}` : '/students'

  async function save(form: PupilFields) {
    begun.current = true
    const input = {
      name: form.name === shown?.name ? form.name : tidyName(form.name),
      gender: form.gender as Student['gender'],
      dateOfBirth: form.dateOfBirth,
      classId: form.classId,
      parentId: form.parentId || null,
      phone: form.phone.trim() || null,
      address: form.address.trim() || null,
      photoUrl: photo,
      admittedOn: form.admittedOn,
      ...(form.studentNo.trim() ? { studentNo: studentNumber(form.studentNo) } : {}),
    }
    if (shown) await api.updateStudent(shown, input)
    else await api.createStudent(input)
    return back
  }

  return (
    <RecordForm<PupilFields>
      page={{
        section: 'Students', title: shown ? 'Edit Student' : 'Add New Student', back,
        action: shown ? <DeleteStudent id={shown.id} onError={setProblem} /> : <NewEnrollment />,
      }}
      start={{
        name: shown?.name ?? '', gender: shown?.gender ?? '', dateOfBirth: shown?.dateOfBirth ?? '',
        classId: shown?.classId ?? '', parentId: shown?.parentId ?? '', phone: shown?.phone ?? '', address: shown?.address ?? '',
        studentNo: ownNumber, admittedOn: shown?.admittedOn ?? today(),
      }}
      check={(form) => checkPupil(form, today(), { editing: ownNumber !== '', heldBy: (no) => holders.get(no) })}
      save={save} problem={problem} saveLabel={shown ? 'Save Changes' : 'Save Student'}
    >
      {(control) => (
        <>
          <FieldGroup title="Personal Details">
            <PhotoField photo={photo} onChange={setPhoto} />
            <Field control={control} name="name" label="Full Name" required wide>
              {(input) => <input {...input} maxLength={LIMITS.name.max} placeholder="e.g. Kofi Mensah" />}
            </Field>
            <Field control={control} name="gender" label="Gender" required>
              {(input) => <select {...input}><Options none="Select gender" choices={[{ value: 'male', label: 'Male' }, { value: 'female', label: 'Female' }]} /></select>}
            </Field>
            <Field control={control} name="dateOfBirth" label="Date of Birth" required>
              {(input) => <input {...input} type="date" max={today()} />}
            </Field>
            <Field control={control} name="phone" label="Phone">
              {(input) => <input {...input} maxLength={LIMITS.phone.max} placeholder="+233 XX XXX XXXX" />}
            </Field>
            <Field control={control} name="address" label="Address">
              {(input) => <input {...input} maxLength={LIMITS.address.max} placeholder="Town / Area, Region" />}
            </Field>
          </FieldGroup>
          <FieldGroup title="Academic & Family">
            <Field control={control} name="classId" label="Class" required note={classes.note}>
              {(input) => <select {...input}><Options none="Select class" choices={classes.choices} own={shown && { value: shown.classId, label: shown.className || 'Their class' }} /></select>}
            </Field>
            <Field control={control} name="parentId" label="Parent / Guardian" note={parents.note}>
              {(input) => <select {...input}><Options none="No parent linked" choices={parents.choices} own={shown?.parentId ? { value: shown.parentId, label: shown.parentName || 'Their parent' } : null} /></select>}
            </Field>
            <Field control={control} name="studentNo" label="Student ID" required={ownNumber !== ''} note={ownNumber ? undefined : 'Leave empty to give the next free ID.'}>
              {(input) => <input {...input} maxLength={LIMITS.studentNo.max} style={{ textTransform: 'uppercase' }} />}
            </Field>
            <Field control={control} name="admittedOn" label="Date Admitted" required>
              {(input) => <input {...input} type="date" max={today()} />}
            </Field>
          </FieldGroup>
        </>
      )}
    </RecordForm>
  )
}
