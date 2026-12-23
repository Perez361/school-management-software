'use client'
import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useAuth } from '@/lib/auth-context'
import { useBilling } from '@/lib/billing'
import Sidebar from '@/components/layout/Sidebar'
import { LiveDataProvider } from '@/lib/live-data'
import { NotificationsProvider } from '@/lib/notifications-context'
import { TermsProvider } from '@/lib/terms'
import NotificationPanel from '@/components/layout/NotificationPanel'
import OfflineSupport from '@/components/layout/OfflineSupport'
import { coveredByLock, LockedScreen, SubscriptionNotice } from '@/components/layout/SubscriptionNotice'
import { UpdateNotice } from '@/components/layout/UpdateNotice'
import CommandPalette from '@/components/CommandPalette.prototype'

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const router = useRouter()
  const pathname = usePathname()
  const billing = useBilling()
  const locked = coveredByLock(billing, pathname)

  useEffect(() => {
    if (!loading && !user) router.replace('/')
  }, [user, loading, router])

  if (loading || !user) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', background: 'var(--cream)' }}>
        <div style={{ fontFamily: 'var(--font-heading)', fontSize: 16, color: 'var(--navy)', opacity: 0.5 }}>Loading…</div>
      </div>
    )
  }

  return (
    <div className="app-shell" style={{ flexDirection: 'column' }}>
      {/*
        On wide windows the sidebar sits side by side with main-content. On narrow
        ones (768px or less) .app-row stacks: Sidebar's mobile-topbar goes above
        main-content and the sidebar becomes a fixed drawer (see globals.css).
      */}
      <div className="app-row">
        <TermsProvider>
          <NotificationsProvider>
            <Sidebar />
            <main className="main-content">
              <LiveDataProvider>
                <OfflineSupport />
                <UpdateNotice />
                <SubscriptionNotice billing={billing} />
                {locked && billing ? <LockedScreen billing={billing} /> : children}
              </LiveDataProvider>
            </main>
            <NotificationPanel />
            {/* PROTOTYPE: Ctrl+K command palette, development builds only. */}
            {process.env.NODE_ENV !== 'production' && <CommandPalette />}
          </NotificationsProvider>
        </TermsProvider>
      </div>
    </div>
  )
}
