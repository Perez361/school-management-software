'use client'
// "A new version is ready" banner, and the Settings section for updates.
import { useCallback, useEffect, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { checkForUpdate, installUpdate, type AvailableUpdate, type UpdateProgress } from '@/lib/updates'

const FIRST_CHECK_MS = 15_000
const RECHECK_MS = 6 * 60 * 60_000

function percent(p: UpdateProgress | null) {
  return p?.total ? ` ${Math.min(100, Math.round((p.downloaded / p.total) * 100))}%` : '…'
}

/** Installs an update with progress; shared by the banner and Settings. */
function useInstall() {
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [installing, setInstalling] = useState(false)
  const [error, setError] = useState('')
  const install = useCallback(async (update: AvailableUpdate) => {
    setError(''); setInstalling(true)
    try { await installUpdate(update, setProgress) }
    catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)); setInstalling(false) }
  }, [])
  return { install, installing, progress, error }
}

export function UpdateNotice() {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const { install, installing, progress, error } = useInstall()

  useEffect(() => {
    let stopped = false
    const look = () => checkForUpdate().then((u) => { if (!stopped && u && u !== 'unavailable') setUpdate(u) }).catch(() => {})
    const first = setTimeout(look, FIRST_CHECK_MS)
    const again = setInterval(look, RECHECK_MS)
    return () => { stopped = true; clearTimeout(first); clearInterval(again) }
  }, [])

  if (!update || dismissed) return null
  return (
    <div role="status" style={{ position: 'sticky', top: 0, zIndex: 48, background: '#ecfdf5', color: '#065f46', padding: '10px 18px', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid #a7f3d0' }}>
      <span>Version {update.version} of the app is ready{update.body ? `: ${update.body.split('\n')[0]}` : '.'}</span>
      <button type="button" onClick={() => install(update)} disabled={installing} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 12px', borderRadius: 7, border: 'none', background: '#047857', color: '#fff', fontWeight: 700, fontSize: 12, cursor: installing ? 'wait' : 'pointer' }}>
        <Download size={13} /> {installing ? `Installing${percent(progress)}` : 'Install and restart'}
      </button>
      {!installing && <button type="button" onClick={() => setDismissed(true)} style={{ background: 'none', border: 'none', color: '#065f46', textDecoration: 'underline', cursor: 'pointer', fontSize: 12 }}>Later</button>}
      {error && <span style={{ color: '#b91c1c' }}>{error}</span>}
    </div>
  )
}

/** Settings: this computer's version, and checking for a newer one. */
export function UpdatesSection({ sectionStyle, header }: { sectionStyle: React.CSSProperties; header: (icon: React.ReactNode, title: string, subtitle: string) => React.ReactNode }) {
  const [state, setState] = useState<'idle' | 'checking' | 'none' | 'unavailable' | 'failed'>('idle')
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const { install, installing, progress, error } = useInstall()
  const version = process.env.NEXT_PUBLIC_APP_VERSION ?? '—'

  async function check() {
    setState('checking'); setUpdate(null)
    try {
      const u = await checkForUpdate()
      if (u === 'unavailable') setState('unavailable')
      else if (u) { setUpdate(u); setState('idle') }
      else setState('none')
    } catch { setState('failed') }
  }

  const text: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-secondary)' }
  return (
    <div style={sectionStyle}>
      {header(<RefreshCw size={15} color="var(--gold)" />, 'App Updates', `This computer runs version ${version}`)}
      <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {update ? (
          <>
            <div style={{ ...text, color: '#065f46', fontWeight: 600 }}>Version {update.version} is ready.</div>
            {update.body && <div style={{ ...text, whiteSpace: 'pre-wrap' }}>{update.body}</div>}
            <div>
              <button type="button" onClick={() => install(update)} disabled={installing} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#047857', color: '#fff', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 700, cursor: installing ? 'wait' : 'pointer' }}>
                {installing ? `Installing${percent(progress)}` : 'Install and restart'}
              </button>
            </div>
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <button type="button" onClick={check} disabled={state === 'checking'} style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
              {state === 'checking' ? 'Checking…' : 'Check for updates'}
            </button>
            {state === 'none' && <span style={{ ...text, color: '#15803d' }}>This is the latest version.</span>}
            {state === 'unavailable' && <span style={text}>This copy of the app can’t update itself (it wasn’t installed from a release). Install the latest release to get updates.</span>}
            {state === 'failed' && <span style={{ ...text, color: '#b91c1c' }}>Couldn’t check for updates. Check the internet connection.</span>}
          </div>
        )}
        {error && <div style={{ ...text, color: '#b91c1c' }}>{error}</div>}
      </div>
    </div>
  )
}
