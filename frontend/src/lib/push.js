import { api } from '../api'
import { isNative } from './native'
import { disableNativePush, enableNativePush, nativePushEnabled } from './nativePush'

// Inside the Capacitor shell there is no service worker or PushManager;
// notifications go through Firebase instead (lib/nativePush), and the app
// is by definition "installed", so the add-to-home-screen hint never shows.
export function isPushSupported() {
  if (isNative) return true
  return 'serviceWorker' in navigator && 'PushManager' in window
}

export function isStandalone() {
  if (isNative) return true
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
}

export function isIOS() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent)
}

function urlBase64ToUint8Array(base64) {
  const padded = base64.padEnd(base64.length + (4 - (base64.length % 4)) % 4, '=')
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

// Reflects whatever the browser actually has, rather than a locally-cached
// flag that can drift (permission revoked outside the app, etc).
export async function getPushSubscriptionState() {
  if (isNative) return nativePushEnabled()
  if (!isPushSupported()) return false
  try {
    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.getSubscription()
    return subscription != null
  } catch {
    return false
  }
}

// Swallows every failure (unsupported, permission denied, network) — a
// user who hasn't installed the PWA or declines the permission prompt
// should just silently stay unsubscribed, not see an error. Still logs to
// the console so a real bug doesn't disappear without a trace.
export async function subscribeToPush() {
  if (isNative) return enableNativePush()
  if (!isPushSupported()) return false
  try {
    // Must be the first awaited call after the click, with nothing before
    // it — Safari/WebKit treats the permission prompt as tied to the
    // original user gesture and silently fails pushManager.subscribe() if
    // an earlier await (e.g. a network round-trip) already spent it.
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') return false

    const { ok, data } = await api.pushPublicKey()
    if (!ok || !data.public_key) return false

    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(data.public_key),
    })

    const json = subscription.toJSON()
    const res = await api.subscribePush({
      endpoint: json.endpoint,
      keys: json.keys,
    })
    if (!res.ok) {
      // The server refused the endpoint (e.g. a push host it doesn't
      // recognise). Undo the browser-side subscription too — otherwise the
      // Profile toggle, which reads browser state, shows push as on while
      // the server has no row and nothing will ever arrive.
      console.error('[push] server rejected subscription:', res.status, res.data?.error, json.endpoint)
      await subscription.unsubscribe()
    }
    return res.ok
  } catch (err) {
    console.error('[push] subscribe failed:', err)
    return false
  }
}

export async function unsubscribeFromPush() {
  if (isNative) return disableNativePush()
  if (!isPushSupported()) return false
  try {
    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.getSubscription()
    if (!subscription) return true

    const endpoint = subscription.endpoint
    await subscription.unsubscribe()
    await api.unsubscribePush(endpoint)
    return true
  } catch (err) {
    console.error('[push] unsubscribe failed:', err)
    return false
  }
}
