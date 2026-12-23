// PROTOTYPE: what the home screen variants draw on. Read-only: paying still
// happens on the child's Fees tab, which the variants open.
import { useCallback, useEffect, useState } from 'react'
import { api, isOffline, type Attendance, type ChildOverview, type Fees, type Me, type Notice, type TermResults } from '../../api'
import type { ChildTab } from '../Child'

export interface HomeActions {
  onOpenChild: (id: string, name: string) => void
  onOpenTab: (id: string, name: string, tab: ChildTab) => void
  onOpenNotices: () => void
  onSignOut: () => void
}

export interface HomeData {
  me: Me | null
  notices: Notice[]
  /** Each child's overview (fees owed, attendance, latest results), by child id. */
  overviews: Record<string, ChildOverview>
  saved: boolean
  error: string
  refreshing: boolean
  refresh: () => Promise<void>
}

export function useHomeData(): HomeData {
  const [me, setMe] = useState<Me | null>(null)
  const [notices, setNotices] = useState<Notice[]>([])
  const [overviews, setOverviews] = useState<Record<string, ChildOverview>>({})
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    try {
      const [m, n] = await Promise.all([api.me(), api.notices().catch(() => ({ data: [] as Notice[], saved: true }))])
      setMe(m.data); setNotices(n.data); setSaved(m.saved); setError('')
      const pairs = await Promise.all(m.data.children.map((c) =>
        api.child(c.id).then((r) => [c.id, r.data] as const).catch(() => null)))
      setOverviews(Object.fromEntries(pairs.filter((p) => p !== null)))
    } catch (e) {
      setError(isOffline(e) ? 'No connection, and nothing saved on this phone yet. Try again when you are online.' : e instanceof Error ? e.message : String(e))
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const refresh = useCallback(async () => { setRefreshing(true); await load(); setRefreshing(false) }, [load])
  return { me, notices, overviews, saved, error, refreshing, refresh }
}

/** One child's attendance days, results and bills, for the variants that show more than the overview. */
export interface ChildDetail { attendance: Attendance | null; results: TermResults[]; fees: Fees | null }

export function useChildDetails(ids: string[]): Record<string, ChildDetail> {
  const [details, setDetails] = useState<Record<string, ChildDetail>>({})
  const key = ids.join(',')
  useEffect(() => {
    let stale = false
    void Promise.all(key.split(',').filter(Boolean).map(async (id) => {
      const [attendance, results, fees] = await Promise.all([
        api.attendance(id).then((r) => r.data).catch(() => null),
        api.results(id).then((r) => r.data).catch(() => [] as TermResults[]),
        api.fees(id).then((r) => r.data).catch(() => null),
      ])
      return [id, { attendance, results, fees }] as const
    })).then((pairs) => { if (!stale) setDetails(Object.fromEntries(pairs)) })
    return () => { stale = true }
  }, [key])
  return details
}

export const initial = (name: string) => name.trim().charAt(0).toUpperCase()

/** Present days as a share of days recorded, or null when nothing is recorded. */
export function attendanceRate(att: ChildOverview['attendance'] | null | undefined): number | null {
  return att && att.totalDays > 0 ? Math.round((att.present / att.totalDays) * 100) : null
}

/** "Today", "Yesterday" or "Tue 8 Dec". */
export function dayHeading(value: string, now = new Date()): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value)
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`
  if (key(d) === key(now)) return 'Today'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (key(d) === key(yesterday)) return 'Yesterday'
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}
