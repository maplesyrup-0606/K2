// Google / Apple sign-in inside the Capacitor shells. The device SDK does
// the sign-in and gives us an ID token; the server verifies it and answers
// with a bearer token (routes_auth: /api/auth/<provider>/native). Only ever
// called when lib/native.isNative, so the plugin import stays off the web.
import { api } from '../api'
import { setAuthToken } from './authToken'
import { platform } from './native'

const APP_ID = 'com.k2bouldering.app'
const GOOGLE_WEB_CLIENT_ID = import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ?? ''
const GOOGLE_IOS_CLIENT_ID = import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID ?? ''

let initialised = null

// Which providers this build can actually offer. Google needs the OAuth
// client ids baked in at build time (the iOS SDK aborts the whole app if
// it is initialised without one); Apple only exists on iOS.
export function nativeProviderAvailable(provider) {
  if (provider === 'google') {
    return Boolean(GOOGLE_WEB_CLIENT_ID) && (platform !== 'ios' || Boolean(GOOGLE_IOS_CLIENT_ID))
  }
  if (provider === 'apple') return platform === 'ios'
  return false
}

// Resolves to the module (never the plugin object itself: Capacitor plugins
// are proxies, and resolving a promise with one makes JS call `.then()` on
// the native side, which doesn't exist).
async function loadSocialLogin() {
  const module = await import('@capgo/capacitor-social-login')
  if (!initialised) {
    initialised = module.SocialLogin.initialize({
      ...(nativeProviderAvailable('google') ? {
        google: {
          webClientId: GOOGLE_WEB_CLIENT_ID,
          iOSClientId: GOOGLE_IOS_CLIENT_ID,
          // Lets iOS mint tokens the server can verify with the web client id.
          iOSServerClientId: GOOGLE_WEB_CLIENT_ID,
        },
      } : {}),
      // Apple is only offered on iOS; on Android the plugin would demand a
      // web redirect URL for it and refuse to initialise at all.
      ...(nativeProviderAvailable('apple') ? { apple: { clientId: APP_ID } } : {}),
    })
  }
  await initialised
  return module
}

function looksCancelled(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? error ?? ''}`
  return /cancel/i.test(text)
}

// Resolves to { ok: true } (token stored, caller reloads), { ok: false,
// cancelled: true } (user backed out, say nothing) or { ok: false, error }.
export async function nativeSignIn(provider) {
  if (!nativeProviderAvailable(provider)) {
    return { ok: false, error: 'That sign-in method isn’t set up in this build yet. Use your email and password.' }
  }
  let login
  try {
    const { SocialLogin } = await loadSocialLogin()
    login = await SocialLogin.login({
      provider,
      options: provider === 'apple' ? { scopes: ['email', 'name'] } : {},
    })
  } catch (error) {
    if (looksCancelled(error)) return { ok: false, cancelled: true }
    console.error('native sign-in failed', error)
    return { ok: false, error: 'Sign-in didn’t complete. Please try again.' }
  }

  const idToken = login?.result?.idToken
  if (!idToken) return { ok: false, error: 'Sign-in didn’t return an identity token. Please try again.' }

  let res
  if (provider === 'apple') {
    const profile = login.result.profile ?? {}
    const fullName = [profile.givenName, profile.familyName].filter(Boolean).join(' ') || null
    res = await api.nativeAppleLogin(idToken, fullName, platform)
  } else {
    res = await api.nativeGoogleLogin(idToken, platform)
  }
  if (!res.ok) return { ok: false, error: res.data?.error || 'Sign-in failed. Please try again.' }
  setAuthToken(res.data.token)
  return { ok: true }
}
