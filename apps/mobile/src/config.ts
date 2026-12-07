import Constants from 'expo-constants'

const LIVE_API = 'https://sms-api-bidh.onrender.com'
const LOCAL_API_PORT = 4000

/**
 * While developing (`pnpm --filter @sms/mobile start`), the phone already
 * reaches this computer to load the app; Expo tells us that address
 * (hostUri, e.g. "192.168.0.4:8081"), so the local API is on the same host.
 */
function localApi(): string | null {
  const host = Constants.expoConfig?.hostUri?.split(':')[0]
  return host ? `http://${host}:${LOCAL_API_PORT}` : null
}

/**
 * Where the platform API lives:
 *   EXPO_PUBLIC_API_URL if set (e.g. the live API while developing),
 *   else this computer's API while developing,
 *   else the live API (store and preview builds).
 */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || (__DEV__ ? localApi() : null) || LIVE_API).replace(/\/+$/, '')

/** The app's link scheme (app.json "scheme"); the API's payment return page hands back to it. */
export const APP_SCHEME = 'schoolparents'
