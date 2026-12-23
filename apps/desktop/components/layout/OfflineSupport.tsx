'use client'
// Keeps offline mode working while the app is open:
//   - refreshes this computer's copy of the school's main lists every 5 minutes
//   - re-fetches the open screen after offline changes sync or the connection returns
//   - shows a banner when the computer has been offline too long to make changes
import { useEffect } from 'react'
import { refreshOfflineCopy } from '@/lib/api'
import { useLiveData } from '@/lib/live-data'
import { connectionStatus, onConnectionChange } from '@/lib/offline/connection'
import { onSynced } from '@/lib/offline/outbox'
import { useSync } from '@/lib/offline/use-sync'

export default function OfflineSupport() {
  const { bump } = useLiveData()
  const { readOnly } = useSync()

  useEffect(() => {
    void refreshOfflineCopy()
    const timer = setInterval(() => { if (connectionStatus() === 'online') void refreshOfflineCopy() }, 5 * 60_000)
    const stopSynced = onSynced(bump)
    const stopConnection = onConnectionChange((s) => {
      if (s === 'online') { bump(); void refreshOfflineCopy() }
    })
    return () => { clearInterval(timer); stopSynced(); stopConnection() }
  }, [bump])

  if (!readOnly) return null
  return (
    <div role="alert" style={{ position: 'sticky', top: 0, zIndex: 50, background: '#7f1d1d', color: '#fef2f2', padding: '10px 18px', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600 }}>
      This computer has not reached the server for more than 7 days, so changes are paused. You can still look things up. Connect to the internet to continue.
    </div>
  )
}
