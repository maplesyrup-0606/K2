// Push notifications inside the Capacitor shells, via Firebase Cloud
// Messaging on both platforms (Firebase relays to APNs on iOS). lib/push.js
// routes here when lib/native.isNative, so the Profile toggle and the
// enable-notifications prompt work unchanged. The plugin is imported lazily
// so the web bundle never loads Firebase.
import { api } from '../api'
import { platform } from './native'

// Whether this install has registered its token with the server. The OS
// permission alone isn't enough: a user can turn K2's toggle off while
// leaving the system permission granted.
const REGISTERED_KEY = 'k2.nativePushRegistered'

function remembered() {
  try {
    return localStorage.getItem(REGISTERED_KEY) === '1'
  } catch {
    return false
  }
}

function remember(on) {
  try {
    if (on) localStorage.setItem(REGISTERED_KEY, '1')
    else localStorage.removeItem(REGISTERED_KEY)
  } catch {
    // Without storage we'll just ask the server again next time.
  }
}

// Returns the module, not the plugin object: a Capacitor plugin is a proxy
// that treats any property as a native method, so resolving a promise with
// it would make JS call a non-existent `.then()` on the native side.
function loadMessaging() {
  return import('@capacitor-firebase/messaging')
}

export async function nativePushEnabled() {
  if (!remembered()) return false
  try {
    const { FirebaseMessaging } = await loadMessaging()
    const { receive } = await FirebaseMessaging.checkPermissions()
    return receive === 'granted'
  } catch {
    return false
  }
}

export async function enableNativePush() {
  try {
    const { FirebaseMessaging } = await loadMessaging()
    const { receive } = await FirebaseMessaging.requestPermissions()
    if (receive !== 'granted') return false
    const { token } = await FirebaseMessaging.getToken()
    const res = await api.registerDevice(platform, token)
    if (!res.ok) console.error('[push] server rejected device token:', res.status, res.data?.error)
    remember(res.ok)
    return res.ok
  } catch (error) {
    console.error('[push] native enable failed:', error)
    return false
  }
}

export async function disableNativePush() {
  try {
    const { FirebaseMessaging } = await loadMessaging()
    try {
      const { token } = await FirebaseMessaging.getToken()
      await api.unregisterDevice(token)
    } catch {
      // No token to hand back (permission revoked meanwhile) — fine.
    }
    await FirebaseMessaging.deleteToken().catch(() => {})
    remember(false)
    return true
  } catch (error) {
    console.error('[push] native disable failed:', error)
    return false
  }
}

// Keeps the server's copy of a rotated token fresh, and opens the right
// screen when a notification is tapped. Returns a cleanup function.
// Android notification channel. Users see its name under the app's
// notification settings; the backend addresses it by id (fcm.py) and the
// manifest names it as the default for background deliveries.
export const ANDROID_CHANNEL = { id: 'k2_default', name: 'Activity', description: 'Reactions, comments, follows and plan updates' }

export async function attachNativePush({ navigate }) {
  const { FirebaseMessaging } = await loadMessaging()
  if (platform === 'android') {
    // Idempotent; importance 4 = heads-up with sound.
    FirebaseMessaging.createChannel({ ...ANDROID_CHANNEL, importance: 4 }).catch(() => {})
  }
  const rotated = await FirebaseMessaging.addListener('tokenReceived', ({ token }) => {
    if (remembered()) api.registerDevice(platform, token)
  })
  const tapped = await FirebaseMessaging.addListener('notificationActionPerformed', ({ notification }) => {
    const url = notification?.data?.url
    if (typeof url === 'string' && url.startsWith('/')) navigate(url)
  })
  return () => {
    rotated.remove()
    tapped.remove()
  }
}
