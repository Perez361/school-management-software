// Push notifications: amounts owed, payments received, results, school notices.
// Push needs a real phone and a development or store build (not Expo Go on
// Android since SDK 53); elsewhere this quietly does nothing.
import Constants from 'expo-constants'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import { api } from './api'

// Show notifications while the app is open, too.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldPlaySound: true, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }),
})

let registeredToken: string | null = null

/** Asks permission and tells the API this phone's push token. Never throws. */
export async function registerForPush(): Promise<string | null> {
  try {
    if (!Device.isDevice) return null
    // Android 13+: the channel must exist before asking, or no prompt appears.
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'School updates',
        importance: Notifications.AndroidImportance.HIGH,
        lightColor: '#C9A84C',
      })
    }
    const current = await Notifications.getPermissionsAsync()
    let granted = current.granted || current.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
    if (!granted) granted = (await Notifications.requestPermissionsAsync()).granted
    if (!granted) return null
    const projectId = Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId
    if (!projectId) return null // set when the app is set up with EAS (development or store build)
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data
    await api.savePushToken(token, Platform.OS === 'ios' ? 'ios' : 'android')
    registeredToken = token
    return token
  } catch {
    return null
  }
}

/** Stops notifications to this phone (on sign-out). */
export async function unregisterPush(): Promise<void> {
  if (registeredToken) await api.forgetPushToken(registeredToken).catch(() => {})
  registeredToken = null
}

/** Which screen a tapped notification should open: { screen: 'notices' | 'fees' | 'results', studentId? }. */
export function onNotificationTap(fn: (data: Record<string, unknown>) => void): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener((response) => {
    fn((response.notification.request.content.data ?? {}) as Record<string, unknown>)
  })
  return () => sub.remove()
}
