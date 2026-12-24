'use client'
// Adding and editing a staff member. Unlike pupils and parents, staff are
// saved online only.
import { useWatch, type Control } from 'react-hook-form'
import { ALL_SUBJECTS, checkStaff, JOB_TITLES, LIMITS, teaches, tidyName, type StaffFields } from '@sms/shared/people'
import { api, type Staff } from '@/lib/api'
import { useSendOnce } from '@/lib/use-send-once'
import { Field, FieldGroup, Options, RecordForm, useChoices } from '@/components/RecordForm'

const same = (value: string) => ({ value, label: value })

/** What a teacher teaches. For an office role: what saving will take off them. */
function Teaching({ control, shown }: { control: Control<StaffFields>; shown?: Staff }) {
  const jobTitle = useWatch({ control, name: 'jobTitle' })
  const classes = useChoices(api.getClasses, (c) => ({ value: c.id, label: c.name }))
  const subjects = useChoices(api.getSubjects, (s) => same(s.name))
  const ownClass = shown?.classId ? { value: shown.classId, label: shown.className || 'Their class' } : null

  if (!teaches(jobTitle)) {
    const had = [shown?.subject && `as teaching ${shown.subject}`, ownClass && `as class teacher of ${ownClass.label}`].filter(Boolean)
    return had.length === 0 ? null : (
      <p role="status" style={{ gridColumn: '1 / -1', padding: '10px 14px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', fontFamily: 'var(--font-body)', fontSize: 12, color: '#92400e', lineHeight: 1.5 }}>
        They are recorded {had.join(' and ')}. Saving with this role removes {had.length > 1 ? 'both' : 'that'}.
      </p>
    )
  }
  const all = [ALL_SUBJECTS, ...subjects.choices.map((s) => s.value).filter((name) => name !== ALL_SUBJECTS)]
  return (
    <>
      <Field control={control} name="subject" label="Subject Taught" note={subjects.note}>
        {(input) => <select {...input}><Options none="No subject" choices={all.map(same)} own={shown?.subject ? same(shown.subject) : null} /></select>}
      </Field>
      <Field control={control} name="classId" label="Class Teacher Of" note={classes.note}>
        {(input) => <select {...input}><Options none="Not a class teacher" choices={classes.choices} own={ownClass} /></select>}
      </Field>
    </>
  )
}

/** `shown` is the staff member being edited, as they are when the form opens. Without it a new one is added. */
export default function StaffForm({ shown }: { shown?: Staff }) {
  const adding = useSendOnce(api.createStaff)

  async function save(form: StaffFields) {
    const input = {
      name: form.name === shown?.name ? form.name : tidyName(form.name),
      jobTitle: form.jobTitle,
      subject: (teaches(form.jobTitle) && form.subject) || null,
      classId: (teaches(form.jobTitle) && form.classId) || null,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
    }
    if (shown) await api.updateStaff(shown, input)
    else if (!await adding.submit(input)) return null
    return '/staff'
  }

  return (
    <RecordForm<StaffFields>
      page={{ section: 'Staff', title: shown ? 'Edit Staff Member' : 'Add Staff Member', back: '/staff' }}
      start={{
        name: shown?.name ?? '', jobTitle: shown?.jobTitle ?? 'Teacher', subject: shown?.subject ?? '', classId: shown?.classId ?? '',
        phone: shown?.phone ?? '', email: shown?.email ?? '',
      }}
      check={checkStaff} save={save} saveLabel={shown ? 'Save Changes' : 'Save Staff Member'}
      problem={adding.error} unanswered={adding.unanswered} online
    >
      {(control) => (
        <FieldGroup title="Staff Details">
          <Field control={control} name="name" label="Full Name" required wide>
            {(input) => <input {...input} maxLength={LIMITS.name.max} placeholder="e.g. Mr. Emmanuel Asare" />}
          </Field>
          <Field control={control} name="jobTitle" label="Role" required wide>
            {(input) => <select {...input}><Options none="Select role" choices={JOB_TITLES} own={shown && same(shown.jobTitle)} /></select>}
          </Field>
          <Teaching control={control} shown={shown} />
          <Field control={control} name="phone" label="Phone">
            {(input) => <input {...input} maxLength={LIMITS.phone.max} placeholder="+233 XX XXX XXXX" />}
          </Field>
          <Field control={control} name="email" label="Email">
            {(input) => <input {...input} type="email" maxLength={LIMITS.email.max} placeholder="staff@school.edu.gh" />}
          </Field>
        </FieldGroup>
      )}
    </RecordForm>
  )
}
