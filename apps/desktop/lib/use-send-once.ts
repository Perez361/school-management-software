'use client'
import { useState } from 'react'
import { ApiError } from './http'
import { errorMessage } from './utils'

/**
 * Sends a form that needs a connection, and never twice. When the answer is
 * lost it may have been saved all the same, so trying again sends exactly what
 * was sent before, with the same `id`, and the server does nothing the second
 * time. Keep the form as it was while `unanswered`: changes would not be sent.
 */
export function useSendOnce<T extends { id: string }>(send: (input: T) => Promise<unknown>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lost, setLost] = useState<T | null>(null)

  /** Whether it was saved; if not, `error` says why. */
  async function submit(input: Omit<T, 'id'>): Promise<boolean> {
    const sent = lost ?? ({ ...input, id: crypto.randomUUID() } as T)
    setBusy(true); setError('')
    try {
      await send(sent)
      setLost(null)
      return true
    } catch (err: unknown) {
      const noAnswer = err instanceof ApiError && (err.status === 0 || err.status >= 500)
      setLost(noAnswer ? sent : null)
      setError(noAnswer ? 'No answer from the server, so this may or may not have been saved. Try again: it won’t be saved twice.' : errorMessage(err))
      return false
    } finally { setBusy(false) }
  }

  return { submit, busy, error, unanswered: lost !== null, reset: () => { setError(''); setLost(null) } }
}
