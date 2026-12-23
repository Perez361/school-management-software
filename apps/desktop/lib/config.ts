/** The platform API: localhost during `pnpm dev`, the Render address in builds (.env.production). */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/$/, '')

/** How long a form waits for the server's answer. After that the change waits on this computer and the person can go on. */
export const SAVE_WAIT_MS = 10_000

/** After this long without reaching the server, the app becomes read-only (decision D7). */
export const OFFLINE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000
