'use client'
/**
 * The school's academic calendar, loaded once and shared, plus a term picker.
 * Terms replace the old free-text "Term 1" + "2024" fields.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { api, type AcademicYear } from './api'

export interface TermOption {
  id: string
  name: string
  sequence: number
  academicYearId: string
  academicYearName: string
  isCurrent: boolean
  /** e.g. "Term 1 · 2026/2027" */
  label: string
}

interface TermsValue {
  years: AcademicYear[]
  terms: TermOption[]
  currentTerm: TermOption | null
  loading: boolean
  reload: () => Promise<void>
  termById: (id: string | null | undefined) => TermOption | null
}

const TermsContext = createContext<TermsValue | null>(null)

export function TermsProvider({ children }: { children: ReactNode }) {
  const [years, setYears] = useState<AcademicYear[]>([])
  const [loading, setLoading] = useState(true)

  const reload = useCallback(async () => {
    try {
      setYears(await api.getAcademicYears())
    } finally {
      setLoading(false)
    }
  }, [])

  // Failing here (offline before anything was saved, or a locked subscription) just leaves no terms.
  useEffect(() => { reload().catch(() => {}) }, [reload])

  const value = useMemo<TermsValue>(() => {
    const terms = years.flatMap((y) => y.terms.map((t) => ({
      id: t.id,
      name: t.name,
      sequence: t.sequence,
      academicYearId: y.id,
      academicYearName: y.name,
      isCurrent: t.isCurrent,
      label: `${t.name} · ${y.name}`,
    })))
    const byId = new Map(terms.map((t) => [t.id, t]))
    return {
      years,
      terms,
      currentTerm: terms.find((t) => t.isCurrent) ?? null,
      loading,
      reload,
      termById: (id) => (id ? byId.get(id) ?? null : null),
    }
  }, [years, loading, reload])

  return <TermsContext.Provider value={value}>{children}</TermsContext.Provider>
}

export function useTerms(): TermsValue {
  const ctx = useContext(TermsContext)
  if (!ctx) throw new Error('useTerms must be used within TermsProvider')
  return ctx
}

/**
 * Remembers the chosen term for a screen; starts on the current term.
 * Returns [termId, setTermId]. termId is '' until the calendar has loaded.
 */
export function useSelectedTerm(): [string, (id: string) => void] {
  const { currentTerm } = useTerms()
  const [termId, setTermId] = useState('')
  useEffect(() => {
    if (!termId && currentTerm) setTermId(currentTerm.id)
  }, [currentTerm, termId])
  return [termId, setTermId]
}

/** Drop-down of every term, newest year first, current term marked. */
export function TermSelect({ value, onChange, style, className }: {
  value: string
  onChange: (termId: string) => void
  style?: CSSProperties
  className?: string
}) {
  const { terms } = useTerms()
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} style={style} className={className}>
      {terms.length === 0 && <option value="">No terms yet</option>}
      {terms.map((t) => (
        <option key={t.id} value={t.id}>{t.label}{t.isCurrent ? ' (current)' : ''}</option>
      ))}
    </select>
  )
}
