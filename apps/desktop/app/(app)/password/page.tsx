'use client'
// Changing your own password. Everyone who can sign in may do this; setting
// someone else's is for administrators, on the Users screen.
import { useState } from 'react'
import Link from 'next/link'
import { CheckCircle } from 'lucide-react'
import { checkNewPassword, LIMITS, type PasswordFields } from '@sms/shared/people'
import { PasswordToggle } from '@/components/PasswordToggle'
import { Field, FieldGroup, PageShell, RecordForm, type FieldInput } from '@/components/RecordForm'
import { useAuth } from '@/lib/auth-context'
import { useSendOnce } from '@/lib/use-send-once'

const page = { section: 'Your Account', title: 'Change Your Password', back: '/dashboard' }

function PasswordInput({ input, autoComplete }: { input: FieldInput; autoComplete: 'current-password' | 'new-password' }) {
  const [shown, setShown] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'block' }}>
      <input {...input} type={shown ? 'text' : 'password'} autoComplete={autoComplete} maxLength={LIMITS.password.max} style={{ paddingRight: 46 }} />
      <PasswordToggle shown={shown} onToggle={() => setShown((s) => !s)} />
    </span>
  )
}

export default function PasswordPage() {
  const { changePassword } = useAuth()
  const changing = useSendOnce(({ current, next }: { id: string; current: string; next: string }) => changePassword(current, next))
  const [changed, setChanged] = useState(false)

  async function save({ current, next }: PasswordFields) {
    if (await changing.submit({ current, next })) setChanged(true)
    return null
  }

  if (changed) {
    return (
      <PageShell {...page}>
        <div role="status" className="card" style={{ padding: 'clamp(16px,3vw,22px)', marginBottom: 16, display: 'flex', gap: 12, fontFamily: 'var(--font-body)', fontSize: 13, lineHeight: 1.6 }}>
          <CheckCircle size={18} color="#15803d" style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong style={{ color: '#15803d' }}>Your password has been changed.</strong>
            <div style={{ color: 'var(--text-secondary)' }}>You stay signed in on this computer. Any other computer you are signed in on is signed out within 15 minutes.</div>
          </div>
        </div>
        <Link href={page.back} className="btn-primary">Done</Link>
      </PageShell>
    )
  }
  return (
    <RecordForm<PasswordFields>
      page={page} start={{ current: '', next: '', again: '' }} check={checkNewPassword}
      save={save} saveLabel="Change Password" problem={changing.error} unanswered={changing.unanswered} online
    >
      {(control) => (
        <FieldGroup title="Password">
          <Field control={control} name="current" label="Current Password" required wide>
            {(input) => <PasswordInput input={input} autoComplete="current-password" />}
          </Field>
          <Field control={control} name="next" label="New Password" required note={`At least ${LIMITS.password.min} characters`}>
            {(input) => <PasswordInput input={input} autoComplete="new-password" />}
          </Field>
          <Field control={control} name="again" label="New Password Again" required>
            {(input) => <PasswordInput input={input} autoComplete="new-password" />}
          </Field>
        </FieldGroup>
      )}
    </RecordForm>
  )
}
