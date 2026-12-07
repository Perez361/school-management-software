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
        <div style={{ fontFamily: 'Georgia, serif', fontSize: 16, color: 'var(--navy)', opacity: 0.5 }}>Loading…</div>
      </div>
    )
  }

  return (
    <div className="app-shell" style={{ flexDirection: 'column' }}>
      {/*
        On mobile the sidebar turns into a fixed drawer (CSS handles it).
        The mobile-topbar inside Sidebar renders as a sticky bar at the top of main-content.
        On desktop the sidebar sits as a flex child side-by-side with main-content.
      */}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden', position: 'relative' }}>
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
          </NotificationsProvider>
        </TermsProvider>
      </div>
    </div>
  )
}
