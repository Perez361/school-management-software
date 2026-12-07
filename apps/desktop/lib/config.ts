/** The platform API: localhost during `pnpm dev`, the Render address in builds (.env.production). */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/$/, '')

/** After this long without reaching the server, the app becomes read-only (decision D7). */
export const OFFLINE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000
