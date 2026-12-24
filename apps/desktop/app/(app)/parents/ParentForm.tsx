'use client'
// Adding and editing a parent or guardian.
import { useState } from 'react'
import { checkParent, LIMITS, tidyName, type ParentFields } from '@sms/shared/people'
import { api, type Parent } from '@/lib/api'
import { Field, FieldGroup, PhotoField, RecordForm } from '@/components/RecordForm'

/** `shown` is the parent being edited, as they are when the form opens. Without it a new parent is added. */
export default function ParentForm({ shown }: { shown?: Parent }) {
  const [photo, setPhoto] = useState(shown?.photoUrl ?? null)

  async function save(form: ParentFields) {
    const input = {
      name: form.name === shown?.name ? form.name : tidyName(form.name),
      phone: form.phone.trim(),
      email: form.email.trim() || null,
      address: form.address.trim() || null,
      photoUrl: photo,
    }
    if (shown) await api.updateParent(shown, input)
    else await api.createParent(input)
    return '/parents'
  }

  return (
    <RecordForm<ParentFields>
      page={{ section: 'Parents', title: shown ? 'Edit Parent / Guardian' : 'Add Parent / Guardian', back: '/parents' }}
      start={{ name: shown?.name ?? '', phone: shown?.phone ?? '', email: shown?.email ?? '', address: shown?.address ?? '' }}
      check={checkParent} save={save} saveLabel={shown ? 'Save Changes' : 'Save Parent'}
    >
      {(control) => (
        <FieldGroup title="Contact Details">
          <PhotoField photo={photo} onChange={setPhoto} />
          <Field control={control} name="name" label="Full Name" required wide>
            {(input) => <input {...input} maxLength={LIMITS.name.max} placeholder="e.g. Kwame Mensah" />}
          </Field>
          <Field control={control} name="phone" label="Phone Number" required>
            {(input) => <input {...input} maxLength={LIMITS.parentPhone.max} placeholder="+233 XX XXX XXXX" />}
          </Field>
          <Field control={control} name="email" label="Email Address">
            {(input) => <input {...input} type="email" maxLength={LIMITS.email.max} placeholder="parent@email.com" />}
          </Field>
          <Field control={control} name="address" label="Home Address" wide>
            {(input) => <input {...input} maxLength={LIMITS.address.max} placeholder="Town / Area, Region" />}
          </Field>
        </FieldGroup>
      )}
    </RecordForm>
  )
}
