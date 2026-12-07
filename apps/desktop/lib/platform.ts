/**
 * What differs between the Tauri desktop app and a plain browser (used when
 * developing the UI with `pnpm dev`).
 */

export const isTauri: boolean =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

type SecureKey = 'refresh_token' | 'device_id'

/**
 * Small secrets kept on this computer. In the desktop app they go to the OS
 * credential store (Windows Credential Manager); in a development browser to
 * localStorage.
 */
export const secureStore = {
  async get(key: SecureKey): Promise<string | null> {
    if (isTauri) {
      const { invoke } = await import('@tauri-apps/api/core')
      return invoke<string | null>('secure_get', { key })
    }
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(`sms_${key}`)
  },
  async set(key: SecureKey, value: string): Promise<void> {
    if (isTauri) {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('secure_set', { key, value })
      return
    }
    localStorage.setItem(`sms_${key}`, value)
  },
  async delete(key: SecureKey): Promise<void> {
    if (isTauri) {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('secure_delete', { key })
      return
    }
    localStorage.removeItem(`sms_${key}`)
  },
}

const PAYSTACK_CHECKOUT = 'https://checkout.paystack.com/'

/** Opens a Paystack checkout page in the computer's web browser (the only outside page the app opens). */
export async function openPaymentPage(url: string): Promise<void> {
  if (!url.startsWith(PAYSTACK_CHECKOUT)) throw new Error('Not a Paystack checkout page')
  if (isTauri) {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('open_payment_page', { url })
    return
  }
  window.open(url, '_blank', 'noopener')
}

export interface DeviceInfo {
  id: string
  name: string
  platform: string
  appVersion?: string
}

let device: DeviceInfo | null = null

/** A stable id for this install, created on first use, sent at sign-in. */
export async function getDevice(): Promise<DeviceInfo> {
  if (device) return device
  let id = await secureStore.get('device_id')
  if (!id) {
    id = crypto.randomUUID()
    await secureStore.set('device_id', id)
  }
  const platform = isTauri ? 'windows' : 'web'
  device = {
    id,
    name: `${isTauri ? 'Desktop' : 'Browser'} ${id.slice(0, 4).toUpperCase()}`,
    platform,
    appVersion: process.env.NEXT_PUBLIC_APP_VERSION || undefined,
  }
  return device
}
