'use client'
/**
 * PROTOTYPE ONLY: a command palette for the desktop app. Ctrl+K (or the
 * Search button in the sidebar) opens it on any screen: type to find a page,
 * an action, a pupil or a parent, move with the arrow keys, open with Enter.
 * Pupil and parent search uses the usual API calls, so it works offline from
 * this computer's saved lists. Development builds only (see the app layout).
 *
 * Question it answers: does a keyboard-first "jump anywhere" make the app
 * faster for the office? If yes, build it properly (and drop .prototype).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowRight, CornerDownLeft, FileText, Search, User, UserCheck, Zap } from 'lucide-react'
import { allowedRoutes } from '@sms/shared/permissions'
import { api, type Parent, type Student } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'

/** Asks the palette to open (from a button anywhere). */
export const OPEN_PALETTE = 'sms:open-command-palette'

interface Item { id: string; group: string; label: string; detail?: string; href: string; icon: 'page' | 'action' | 'pupil' | 'parent' }

const PAGES = [
  ['Dashboard', '/dashboard'], ['Students', '/students'], ['Parents', '/parents'], ['Staff', '/staff'],
  ['Classes', '/classes'], ['Subjects', '/subjects'], ['Cumulative Assessments', '/ca-scores'], ['Exam Records', '/exam-records'],
  ['Results', '/results'], ['Attendance', '/attendance'], ['Billing', '/billing'], ['Reports', '/reports'], ['Notices', '/notices'],
  ['Year-End Promotion', '/promotion'], ['Users', '/users'], ['Subscription', '/subscription'], ['Settings', '/settings'],
] as const

const ACTIONS = [
  { label: 'Admit a new student', href: '/students/new', page: '/students', needs: 'students:write' as const },
  { label: 'Record a payment', href: '/billing/new', page: '/billing' },
  { label: 'Take attendance', href: '/attendance', page: '/attendance' },
  { label: 'Enter exam results', href: '/results/enter', page: '/results' },
  { label: 'Send a notice to parents', href: '/notices', page: '/notices' },
  { label: 'Add a parent', href: '/parents/new', page: '/parents' },
  { label: 'See changes made offline', href: '/sync', page: null },
]

const ICONS = { page: FileText, action: Zap, pupil: User, parent: UserCheck }
const matches = (text: string, q: string) => text.toLowerCase().includes(q)

export default function CommandPalette() {
  const router = useRouter()
  const { user, can } = useAuth()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [people, setPeople] = useState<Item[]>([])
  const input = useRef<HTMLInputElement>(null)
  const allowed = useMemo(() => allowedRoutes(user?.role), [user?.role])

  // Ctrl+K / Cmd+K anywhere; the sidebar's Search button sends OPEN_PALETTE.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o) }
    }
    const onOpen = () => setOpen(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener(OPEN_PALETTE, onOpen)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener(OPEN_PALETTE, onOpen) }
  }, [])

  useEffect(() => { if (open) input.current?.focus() }, [open])

  // Pupils and parents, once a couple of letters are typed.
  useEffect(() => {
    const term = q.trim()
    if (!open || term.length < 2) return
    let stale = false
    const t = setTimeout(async () => {
      const [students, parents] = await Promise.all([
        can('students') ? api.getStudents({ q: term, status: 'all' }).catch(() => [] as Student[]) : [] as Student[],
        can('parents') ? api.getParents(term).catch(() => [] as Parent[]) : [] as Parent[],
      ])
      if (stale) return
      setPeople([
        ...students.slice(0, 6).map((s): Item => ({ id: `s-${s.id}`, group: 'Students', label: s.name, detail: `${s.className} · ${s.studentNo}`, href: `/students/detail?id=${s.id}`, icon: 'pupil' })),
        ...parents.slice(0, 4).map((p): Item => ({ id: `p-${p.id}`, group: 'Parents', label: p.name, detail: p.phone, href: `/parents/edit?id=${p.id}`, icon: 'parent' })),
      ])
    }, 200)
    return () => { stale = true; clearTimeout(t) }
  }, [q, open, can])

  const term = q.trim().toLowerCase()
  const items: Item[] = [
    ...ACTIONS.filter((a) => (!a.page || allowed.has(a.page)) && (!a.needs || can(a.needs)) && (!term || matches(a.label, term)))
      .map((a) => ({ id: `a-${a.href}`, group: 'Actions', label: a.label, href: a.href, icon: 'action' as const })),
    ...PAGES.filter(([label, href]) => allowed.has(href) && (!term || matches(label, term)))
      .map(([label, href]) => ({ id: `g-${href}`, group: 'Go to', label, href, icon: 'page' as const })),
    ...(term.length >= 2 ? people : []),
  ]
  const index = Math.min(active, Math.max(items.length - 1, 0))

  function close() { setOpen(false); setQ(''); setActive(0); setPeople([]) }
  function go(item: Item | undefined) { if (!item) return; close(); router.push(item.href) }
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, items.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); go(items[index]) }
  }

  if (!open) return null
  let lastGroup = ''
  return (
    <div onMouseDown={close} style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(30,10,10,0.35)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '12vh' }}>
      <div role="dialog" aria-label="Search the app" onMouseDown={(e) => e.stopPropagation()}
        style={{ width: 'min(620px, 92vw)', background: 'var(--surface)', borderRadius: 14, boxShadow: '0 24px 60px rgba(30,10,10,0.35)', overflow: 'hidden', fontFamily: 'var(--font-body)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', borderBottom: '1px solid var(--border-soft)' }}>
          <Search size={17} color="var(--text-muted)" />
          <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setActive(0) }} onKeyDown={onKeyDown}
            placeholder="Search students, parents, pages and actions…" aria-label="Search"
            style={{ flex: 1, border: 'none', outline: 'none', fontSize: 15, fontFamily: 'var(--font-body)', color: 'var(--text-primary)', background: 'transparent' }} />
          <kbd style={{ fontSize: 11, color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: 5, padding: '1px 6px' }}>Esc</kbd>
        </div>
        <div role="listbox" style={{ maxHeight: '52vh', overflowY: 'auto', padding: '6px 0' }}>
          {items.length === 0 && <div style={{ padding: '22px 16px', fontSize: 13, color: 'var(--text-muted)', textAlign: 'center' }}>Nothing matches “{q}”.</div>}
          {items.map((item, i) => {
            const Icon = ICONS[item.icon]
            const header = item.group !== lastGroup ? item.group : null
            lastGroup = item.group
            const on = i === index
            return (
              <div key={item.id}>
                {header && <div style={{ padding: '8px 16px 4px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>{header}</div>}
                <div role="option" aria-selected={on} onMouseEnter={() => setActive(i)} onClick={() => go(item)}
                  style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '9px 16px', cursor: 'pointer', background: on ? 'var(--gold-pale)' : 'transparent', borderLeft: `3px solid ${on ? 'var(--gold)' : 'transparent'}` }}>
                  <Icon size={15} color={on ? 'var(--navy)' : 'var(--text-muted)'} />
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--navy)' }}>{item.label}</span>
                  {item.detail && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{item.detail}</span>}
                  <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>{on ? <CornerDownLeft size={13} /> : <ArrowRight size={13} style={{ opacity: 0.35 }} />}</span>
                </div>
              </div>
            )
          })}
        </div>
        <div style={{ display: 'flex', gap: 14, padding: '8px 16px', borderTop: '1px solid var(--border-soft)', fontSize: 11, color: 'var(--text-muted)', background: 'var(--surface-2)' }}>
          <span>↑ ↓ to move</span><span>Enter to open</span><span>Ctrl K to open or close, anywhere</span>
          <span style={{ marginLeft: 'auto', fontWeight: 700, color: 'var(--gold)' }}>PROTOTYPE</span>
        </div>
      </div>
    </div>
  )
}
