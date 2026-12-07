/**
 * Updating the desktop app (Phase 9). Release builds made by the release
 * workflow carry an updater key; they check GitHub Releases for a newer
 * signed version, download it, install it and restart. Other builds (and a
 * development browser) have no updater: available() answers false.
 *
 * Calls the updater and process plugins through invoke(), as their official
 * JS packages (@tauri-apps/plugin-updater, @tauri-apps/plugin-process) do.
 */
import { isTauri } from './platform'

export interface AvailableUpdate {
  rid: number
  version: string
  currentVersion: string
  date: string | null
  /** The release notes. */
  body: string | null
}

export type UpdateProgress = { downloaded: number; total: number | null }

type DownloadEvent =
  | { event: 'Started'; data: { contentLength?: number } }
  | { event: 'Progress'; data: { chunkLength: number } }
  | { event: 'Finished' }

/** A newer version, null when up to date, or 'unavailable' when this build can't update itself. */
export async function checkForUpdate(): Promise<AvailableUpdate | null | 'unavailable'> {
  if (!isTauri) return 'unavailable'
  const { invoke } = await import('@tauri-apps/api/core')
  try {
    const found = await invoke<AvailableUpdate | null>('plugin:updater|check', { timeout: 30_000 })
    return found ?? null
  } catch (err) {
    // No updater in this build (made without the updater key).
    if (/not allowed|not found|plugin/i.test(String(err))) return 'unavailable'
    throw err
  }
}

/** Downloads and installs the update, then restarts the app. */
export async function installUpdate(update: AvailableUpdate, onProgress: (p: UpdateProgress) => void): Promise<void> {
  const { Channel, invoke } = await import('@tauri-apps/api/core')
  let downloaded = 0
  let total: number | null = null
  const onEvent = new Channel<DownloadEvent>()
  onEvent.onmessage = (e) => {
    if (e.event === 'Started') total = e.data.contentLength ?? null
    else if (e.event === 'Progress') downloaded += e.data.chunkLength
    onProgress({ downloaded, total })
  }
  await invoke('plugin:updater|download_and_install', { rid: update.rid, onEvent, timeout: 600_000 })
  // On Windows the installer closes the app itself; elsewhere restart into the new version.
  await invoke('plugin:process|restart')
}
