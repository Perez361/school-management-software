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

/**
 * Calls `fn` when the payer reaches the end of Paystack's page (the API's
 * "payment received" page) in the app's payment window. Returns a function
 * that stops listening. In a development browser it never fires.
 */
export function onPaymentWindowFinished(fn: () => void): () => void {
  if (!isTauri) return () => {}
  let stop: (() => void) | null = null
  let stopped = false
  import('@tauri-apps/api/event')
    .then(({ listen }) => listen('payment-window-finished', () => fn()))
    .then((unlisten) => { if (stopped) unlisten(); else stop = unlisten })
    .catch(() => {})
  return () => { stopped = true; stop?.() }
}

/**
 * Calls `fn` when the payment window showing this checkout closes, for
 * whatever reason (paid, or the payer closed it without paying). A window
 * closed to make way for another payment does not count. In a development
 * browser it never fires.
 */
export function onPaymentWindowClosed(checkoutUrl: string, fn: () => void): () => void {
  if (!isTauri) return () => {}
  const code = checkoutUrl.slice(PAYSTACK_CHECKOUT.length)
  let stop: (() => void) | null = null
  let stopped = false
  import('@tauri-apps/api/event')
    .then(({ listen }) => listen<string>('payment-window-closed', (event) => { if (event.payload === code) fn() }))
    .then((unlisten) => { if (stopped) unlisten(); else stop = unlisten })
    .catch(() => {})
  return () => { stopped = true; stop?.() }
}

/**
 * Opens a Paystack checkout page (the only outside page the app opens): in its
 * own app window in the desktop app, in a new browser tab when developing.
 */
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
