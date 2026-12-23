'use client'
// Keeps offline mode working while the app is open:
//   - refreshes this computer's copy of the school's main lists every 5 minutes
//   - re-fetches the open screen after waiting changes are saved or the connection returns
//   - says when a save is still waiting for the server
//   - asks which version stays when someone else changed the same thing
//   - says, on every screen, that a change needs review
//   - shows a banner when the computer has been offline too long to make changes
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Clock, AlertTriangle, X } from 'lucide-react'
import { useConflictDialog } from '@/components/ConflictChoices'
import { refreshOfflineCopy } from '@/lib/api'
import { useLiveData } from '@/lib/live-data'
import { connectionStatus, onConnectionChange } from '@/lib/offline/connection'
import { whyReview } from '@/lib/offline/describe'
import { onSynced, onWaiting, type Review } from '@/lib/offline/outbox'
import { useSync } from '@/lib/offline/use-sync'

const WAITING_NOTICE_MS = 8_000
const text: React.CSSProperties = { padding: '10px 18px', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600 }

function Bar({ icon, colors: [background, color, border], onClose, children }: {
  icon: React.ReactNode; colors: [string, string, string]; onClose: () => void; children: React.ReactNode
}) {
  return (
    <div role="status" style={{ ...text, display: 'flex', alignItems: 'center', gap: 10, background, color, borderBottom: `1px solid ${border}` }}>
      {icon}
      <span style={{ flex: 1 }}>{children}</span>
      <button onClick={onClose} aria-label="Close this message" style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', display: 'inline-flex', padding: 2 }}><X size={15} /></button>
    </div>
  )
}

/**
 * About the save someone just made. It outlives the form: most forms go on to
 * another screen. Goes away by itself, or once everything is sent.
 */
function WaitingBar({ waiting }: { waiting: number }) {
  const [saved, setSaved] = useState<{ label: string } | null>(null)
  useEffect(() => onWaiting((label) => setSaved({ label })), [])
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(null), WAITING_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [saved])

  if (!saved || waiting === 0) return null
  return (
    <Bar icon={<Clock size={15} />} colors={['#eff6ff', '#1e40af', '#bfdbfe']} onClose={() => setSaved(null)}>
      Saved on this computer, waiting for the server<span style={{ fontWeight: 400 }}> ({saved.label})</span>
    </Bar>
  )
}

/** Stays until it is closed or dealt with; closed, it comes back for the next change, and when the app is opened again. */
function ReviewBar({ reviews }: { reviews: Review[] }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const onChangesScreen = usePathname()?.startsWith('/sync')
  const open = reviews.filter((r) => !closed.has(r.opId))
  if (open.length === 0 || onChangesScreen) return null
  return (
    <Bar icon={<AlertTriangle size={15} />} colors={['#fffbeb', '#92400e', '#fde68a']} onClose={() => setClosed(new Set(reviews.map((r) => r.opId)))}>
      {open.length === 1
        ? <>Needs review: {open[0].label}<span style={{ fontWeight: 400 }}> ({whyReview(open[0])})</span></>
        : `${open.length} changes need your review`}
      {' '}<Link href="/sync" style={{ color: 'inherit', textDecoration: 'underline' }}>Review</Link>
    </Bar>
  )
}

export default function OfflineSupport() {
  const { bump } = useLiveData()
  const { readOnly, pending, reviews } = useSync()
  const { asking, dialog } = useConflictDialog()

  useEffect(() => {
    void refreshOfflineCopy()
    const timer = setInterval(() => { if (connectionStatus() === 'online') void refreshOfflineCopy() }, 5 * 60_000)
    // The copy may have been fetched just before those changes were saved.
    const stopSynced = onSynced(() => { bump(); void refreshOfflineCopy() })
    const stopConnection = onConnectionChange((s) => {
      if (s === 'online') { bump(); void refreshOfflineCopy() }
    })
    return () => { clearInterval(timer); stopSynced(); stopConnection() }
  }, [bump])

  return (
    <>
      <div style={{ position: 'sticky', top: 0, zIndex: 50 }}>
        {readOnly && (
          <div role="alert" style={{ ...text, background: '#7f1d1d', color: '#fef2f2' }}>
            This computer has not reached the server for more than 7 days, so changes are paused. You can still look things up. Connect to the internet to continue.
          </div>
        )}
        <ReviewBar reviews={reviews.filter((r) => !asking.has(r.opId))} />
        <WaitingBar waiting={pending.length} />
      </div>
      {dialog}
    </>
  )
}
