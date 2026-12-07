// Where the platform API lives. Set EXPO_PUBLIC_API_URL to try against a
// local API (e.g. http://192.168.0.4:4000 from a phone on the same Wi-Fi).
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'https://sms-api-bidh.onrender.com').replace(/\/+$/, '')

/** The app's link scheme (app.json "scheme"); the API's payment return page hands back to it. */
export const APP_SCHEME = 'schoolparents'
