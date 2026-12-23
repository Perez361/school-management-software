'use client'
// Keeps offline mode working while the app is open:
//   - refreshes this computer's copy of the school's main lists every 5 minutes
//   - re-fetches the open screen after waiting changes are saved or the connection returns
//   - says when a save is still waiting for the server, or was only partly saved
//   - shows a banner when the computer has been offline too long to make changes
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Clock, AlertTriangle, X } from 'lucide-react'
import { refreshOfflineCopy } from '@/lib/api'
import { useLiveData } from '@/lib/live-data'
import { connectionStatus, onConnectionChange } from '@/lib/offline/connection'
import { onSaveNotice, onSynced, type SaveNotice } from '@/lib/offline/outbox'
import { useSync } from '@/lib/offline/use-sync'

const WAITING_NOTICE_MS = 8_000
const bar: React.CSSProperties = { position: 'sticky', top: 0, zIndex: 50, padding: '10px 18px', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600 }

/**
 * About the save someone just made. It outlives the form: most forms go on to
 * another screen. "Waiting" goes away by itself, or once everything is sent.
 */
function SaveMessage({ waiting }: { waiting: number }) {
  const [notice, setNotice] = useState<SaveNotice | null>(null)
  useEffect(() => onSaveNotice(setNotice), [])
  useEffect(() => {
    if (notice?.kind !== 'waiting') return
    const timer = setTimeout(() => setNotice(null), WAITING_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  if (!notice || (notice.kind === 'waiting' && waiting === 0)) return null
  const conflict = notice.kind === 'conflict'
  return (
    <div role="status" style={{ ...bar, display: 'flex', alignItems: 'center', gap: 10, background: conflict ? '#fffbeb' : '#eff6ff', color: conflict ? '#92400e' : '#1e40af', borderBottom: `1px solid ${conflict ? '#fde68a' : '#bfdbfe'}` }}>
      {conflict ? <AlertTriangle size={15} /> : <Clock size={15} />}
      <span style={{ flex: 1 }}>
        {conflict ? 'Saved, except what someone else changed meanwhile' : 'Saved on this computer, waiting for the server'}
        <span style={{ fontWeight: 400 }}> ({notice.label})</span>
        {conflict && <> <Link href="/sync" onClick={() => setNotice(null)} style={{ color: 'inherit', textDecoration: 'underline' }}>Choose which to keep</Link></>}
      </span>
      <button onClick={() => setNotice(null)} aria-label="Close this message" style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', display: 'inline-flex', padding: 2 }}><X size={15} /></button>
    </div>
  )
}

export default function OfflineSupport() {
  const { bump } = useLiveData()
  const { readOnly, pending } = useSync()

  useEffect(() => {
    void refreshOfflineCopy()
    const timer = setInterval(() => { if (connectionStatus() === 'online') void refreshOfflineCopy() }, 5 * 60_000)
    const stopSynced = onSynced(bump)
    const stopConnection = onConnectionChange((s) => {
      if (s === 'online') { bump(); void refreshOfflineCopy() }
    })
    return () => { clearInterval(timer); stopSynced(); stopConnection() }
  }, [bump])

  if (!readOnly) return <SaveMessage waiting={pending.length} />
  return (
    <div role="alert" style={{ ...bar, background: '#7f1d1d', color: '#fef2f2' }}>
      This computer has not reached the server for more than 7 days, so changes are paused. You can still look things up. Connect to the internet to continue.
    </div>
  )
}
