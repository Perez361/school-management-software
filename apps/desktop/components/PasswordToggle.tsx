'use client'
// The eye button inside a password field that shows or hides what was typed.
// Place it inside a `position: relative` wrapper around the input, and give the
// input enough right padding (about 46px) for it.
import { Eye, EyeOff } from 'lucide-react'

export function PasswordToggle({ shown, onToggle, color = '#9ca3af' }: {
  shown: boolean
  onToggle: () => void
  color?: string
}) {
  const label = shown ? 'Hide password' : 'Show password'
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={label}
      title={label}
      style={{
        position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)',
        background: 'none', border: 'none', cursor: 'pointer', padding: 4, color,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      {shown ? <EyeOff size={18} strokeWidth={1.8} /> : <Eye size={18} strokeWidth={1.8} />}
    </button>
  )
}
