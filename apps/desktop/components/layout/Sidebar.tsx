'use client'
import { useState, useEffect } from 'react'
import { useSync } from '@/lib/offline/use-sync'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useAuth } from '@/lib/auth-context'
import {
  LayoutDashboard, Users, UserCheck, UserSquare2, BookOpen,
  FileText, BarChart3, Settings, GraduationCap, LogOut,
  ChevronRight, Menu, X, ClipboardList, ShieldCheck, PenLine, CalendarCheck, Bell, CreditCard, Megaphone, Search, KeyRound,
} from 'lucide-react'
import { CediReceipt } from '@/components/CediIcons'
import { OPEN_PALETTE } from '@/components/CommandPalette.prototype'
import { allowedRoutes } from '@sms/shared/permissions'
import { useNotifications } from '@/lib/notifications-context'

const ALL_NAV_GROUPS = [
  {
    label: 'Main',
    items: [{ label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard }],
  },
  {
    label: 'People',
    items: [
      { label: 'Students', href: '/students', icon: Users },
      { label: 'Parents',  href: '/parents',  icon: UserCheck },
      { label: 'Staff',    href: '/staff',     icon: UserSquare2 },
    ],
  },
  {
    label: 'Academics',
    items: [
      { label: 'Classes',                href: '/classes',       icon: BookOpen },
      { label: 'Subjects',               href: '/subjects',      icon: BookOpen },
      { label: 'Cumulative Assessments', href: '/ca-scores',     icon: ClipboardList },
      { label: 'Exam Records',           href: '/exam-records',  icon: PenLine },
      { label: 'Results',                href: '/results',        icon: BarChart3 },
      { label: 'Attendance',             href: '/attendance',     icon: CalendarCheck },
    ],
  },
  {
    label: 'Administration',
    items: [
      { label: 'Billing',          href: '/billing',    icon: CediReceipt },
      { label: 'Reports',          href: '/reports',    icon: FileText },
      { label: 'Notices',          href: '/notices',    icon: Megaphone },
      { label: 'Year-End Promotion', href: '/promotion', icon: GraduationCap },
      { label: 'Users',            href: '/users',      icon: ShieldCheck },
      { label: 'Subscription',     href: '/subscription', icon: CreditCard },
      { label: 'Settings',         href: '/settings',   icon: Settings },
    ],
  },
]

// Derive active page title for the mobile topbar
function getPageTitle(pathname: string, groups: typeof ALL_NAV_GROUPS, fallback: string) {
  for (const g of groups) {
    for (const item of g.items) {
      if (pathname === item.href || pathname.startsWith(item.href + '/')) {
        return item.label
      }
    }
  }
  return fallback
}

const ROLE_LABELS: Record<string, string> = { school_admin: 'Administrator', teacher: 'Teacher', accountant: 'Accountant' }

/** Connection and waiting changes; opens the Changes screen. */
function SyncBadge({ sync }: { sync: ReturnType<typeof useSync> }) {
  const review = sync.reviews.length
  const waiting = sync.pending.length
  const offline = sync.connection === 'offline'
  const [text, color] =
    review > 0 ? [`${review} change${review === 1 ? '' : 's'} need${review === 1 ? 's' : ''} review`, '#f59e0b']
    : sync.pushing ? ['Syncing…', '#60a5fa']
    : offline ? [`Offline${waiting ? ` · ${waiting} waiting` : ''}`, '#f87171']
    : waiting ? [`${waiting} waiting to sync`, '#60a5fa']
    : ['Online', '#4ade80']
  return (
    <Link href="/sync" title="Connection and waiting changes" style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 12px 8px', padding: '7px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.06)', textDecoration: 'none', fontFamily: 'var(--font-body)', fontSize: 12, color: 'rgba(255,255,255,0.85)' }}>
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
      {text}
    </Link>
  )
}

export default function Sidebar() {
  const pathname = usePathname()
  const router   = useRouter()
  const { user, school, logout } = useAuth()
  const sync = useSync()
  const schoolName = school?.name ?? 'School'
  const { unreadCount, openPanel } = useNotifications()

  // Filter nav to only routes the current user's role can access
  const allowed = allowedRoutes(user?.role)
  const navGroups = ALL_NAV_GROUPS.map(g => ({
    ...g,
    items: g.items.filter(item => allowed.has(item.href)),
  })).filter(g => g.items.length > 0)

  // The drawer stays open only on the page it was opened on, so it closes
  // when a link is followed.
  const [openOn, setOpenOn] = useState<string | null>(null)
  const open = openOn === pathname
  const setOpen = (o: boolean) => setOpenOn(o ? pathname : null)

  // Prevent body scroll when drawer open on mobile
  useEffect(() => {
    if (open) {
      document.body.style.overflow = 'hidden'
    } else {
      document.body.style.overflow = ''
    }
    return () => { document.body.style.overflow = '' }
  }, [open])

  async function handleLogout() {
    if (sync.pending.length > 0 && !confirm(`${sync.pending.length} change(s) saved on this computer have not reached the server yet. They will be sent the next time you sign in on this computer. Sign out anyway?`)) return
    await logout()
    router.push('/')
  }

  const pageTitle = getPageTitle(pathname, navGroups, schoolName)

  const sidebarContent = (
    <>
      {/* Logo row */}
      <div className="sidebar-logo">
        <div className="sidebar-logo-inner">
          <div className="sidebar-logo-icon">
            <GraduationCap size={20} color="#c9a84c" />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="sidebar-logo-title" title={schoolName}>{schoolName}</div>
            <div className="sidebar-logo-sub">Management System</div>
          </div>
          {/* Notification bell */}
          <button
            onClick={openPanel}
            aria-label="Notifications"
            style={{ position: 'relative', background: 'none', border: 'none', cursor: 'pointer', color: 'rgba(255,255,255,0.7)', display: 'flex', alignItems: 'center', padding: 4, flexShrink: 0 }}
          >
            <Bell size={16} />
            {unreadCount > 0 && (
              <span style={{ position: 'absolute', top: 0, right: 0, minWidth: 14, height: 14, borderRadius: 7, background: '#dc2626', color: '#fff', fontFamily: 'var(--font-body)', fontSize: 9, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 3px', lineHeight: 1, transform: 'translate(30%, -20%)' }}>
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </button>
          {/* Close button — visible only on mobile */}
          <button className="sidebar-close-btn" onClick={() => setOpen(false)} aria-label="Close menu">
            <X size={16} />
          </button>
        </div>
      </div>

      {/* PROTOTYPE: opens the Ctrl+K command palette (development builds only). */}
      {process.env.NODE_ENV !== 'production' && (
        <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE))}
          style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '12px 12px 0', padding: '8px 10px', borderRadius: 9, border: '1px solid rgba(201,168,76,0.2)', background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.7)', fontFamily: 'var(--font-body)', fontSize: 12.5, cursor: 'pointer', position: 'relative', zIndex: 1 }}>
          <Search size={14} /> Search
          <kbd style={{ marginLeft: 'auto', fontSize: 10.5, padding: '1px 6px', borderRadius: 5, border: '1px solid rgba(255,255,255,0.2)', color: 'rgba(255,255,255,0.6)', fontFamily: 'var(--font-body)' }}>Ctrl K</kbd>
        </button>
      )}

      {/* Nav links */}
      <nav className="sidebar-nav">
        {navGroups.map((group, gi) => (
          <div key={group.label} style={{ marginBottom: gi < navGroups.length - 1 ? 20 : 0 }}>
            <div className="sidebar-nav-label">{group.label}</div>
            {group.items.map(({ label, href, icon: Icon }) => {
              const active = pathname === href || pathname.startsWith(href + '/')
              return (
                <Link
                  key={href}
                  href={href}
                  className={`nav-link${active ? ' active' : ''}`}
                  style={{
                    background: active ? 'rgba(201,168,76,0.12)' : undefined,
                    borderColor: active ? 'rgba(201,168,76,0.2)' : undefined,
                  }}
                >
                  {active && (
                    <div style={{ position: 'absolute', left: 0, top: '50%', transform: 'translateY(-50%)', width: 3, height: '55%', background: '#c9a84c', borderRadius: '0 2px 2px 0' }} />
                  )}
                  <div className="nav-icon-wrap">
                    <Icon size={15} color={active ? '#c9a84c' : 'rgba(255,255,255,0.6)'} strokeWidth={active ? 2 : 1.75} />
                  </div>
                  <span style={{ flex: 1 }}>{label}</span>
                  {active && <ChevronRight size={12} style={{ opacity: 0.4, flexShrink: 0 }} color="#c9a84c" />}
                </Link>
              )
            })}
          </div>
        ))}
      </nav>

      {/* Footer */}
      <SyncBadge sync={sync} />

      <div className="sidebar-footer">
        <div className="sidebar-user">
          <div className="sidebar-avatar">
            {user?.name?.split(' ').map(n => n[0]).join('').slice(0, 2) ?? 'AD'}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="sidebar-user-name">{user?.name ?? 'Administrator'}</div>
            <div className="sidebar-user-role">{ROLE_LABELS[user?.role ?? ''] ?? user?.role}</div>
          </div>
          <Link href="/password" className="sidebar-password" title="Change your password" aria-label="Change your password">
            <KeyRound size={13} />
          </Link>
          <button className="sidebar-logout" onClick={handleLogout} title="Sign out">
            <LogOut size={13} />
          </button>
        </div>
      </div>
    </>
  )

  return (
    <>
      {/* ── Mobile top bar ── */}
      <div className="mobile-topbar">
        <button className="hamburger-btn" onClick={() => setOpen(true)} aria-label="Open menu">
          <Menu size={20} />
        </button>
        <span className="mobile-topbar-title">{schoolName}</span>
        <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'rgba(201,168,76,0.5)', flex: 1 }}>{pageTitle}</span>
        <button
          onClick={openPanel}
          aria-label="Notifications"
          style={{ position: 'relative', background: 'none', border: 'none', cursor: 'pointer', color: 'rgba(255,255,255,0.8)', display: 'flex', alignItems: 'center', padding: 6 }}
        >
          <Bell size={18} />
          {unreadCount > 0 && (
            <span style={{ position: 'absolute', top: 2, right: 2, minWidth: 14, height: 14, borderRadius: 7, background: '#dc2626', color: '#fff', fontFamily: 'var(--font-body)', fontSize: 9, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 3px' }}>
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
      </div>

      {/* ── Desktop sidebar (always visible) / Mobile drawer ── */}
      <aside className={`sidebar${open ? ' open' : ''}`}>
        {sidebarContent}
      </aside>

      {/* ── Mobile backdrop ── */}
      {open && (
        <div
          className="sidebar-overlay open"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}
    </>
  )
}