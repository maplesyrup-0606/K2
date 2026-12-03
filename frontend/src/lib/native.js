// Everything that differs when the app runs inside the Capacitor shell
// rather than in a browser. The web build never imports a Capacitor plugin
// at module load: the plugin modules are pulled in lazily, only on device.
import { Capacitor } from '@capacitor/core'

export const isNative = Capacitor.isNativePlatform()
// 'ios' | 'android' | 'web'
export const platform = Capacitor.getPlatform()

// Turns a deep link (https://k2.example.com/p/12, or k2://p/12) into the
// in-app path the router understands. Anything that doesn't parse goes home.
export function pathFromDeepLink(url) {
  try {
    const parsed = new URL(url)
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`
    return path.startsWith('/') ? path : `/${path}`
  } catch {
    return '/'
  }
}

// Wires the native lifecycle to the router. `navigate`/`getLocation` come
// from react-router; the function returns a cleanup for useEffect.
export async function attachNativeShell({ navigate, getLocation, isRoot }) {
  if (!isNative) return () => {}

  const [{ App }, { StatusBar, Style }, { SplashScreen }] = await Promise.all([
    import('@capacitor/app'),
    import('@capacitor/status-bar'),
    import('@capacitor/splash-screen'),
  ])
  // The app has rendered its first frame by the time this runs (it is a
  // mount effect); fade the native splash out over it instead of on a timer.
  SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => {})

  // Match the status bar text to the theme (index.css toggles .dark on html).
  const applyStatusBarStyle = () => {
    const dark = document.documentElement.classList.contains('dark')
    StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => {})
  }
  applyStatusBarStyle()
  const themeObserver = new MutationObserver(applyStatusBarStyle)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })

  // Universal Links / App Links and custom-scheme opens while running.
  const urlOpen = await App.addListener('appUrlOpen', ({ url }) => {
    navigate(pathFromDeepLink(url))
  })

  // Android hardware/gesture back: walk the router history, and leave the
  // app only from a top-level tab. Modals that are pure React state close
  // on their own backdrop; they don't participate here.
  const back = await App.addListener('backButton', ({ canGoBack }) => {
    const { pathname } = getLocation()
    if (isRoot(pathname)) App.exitApp()
    else if (canGoBack) navigate(-1)
    else navigate('/', { replace: true }) // cold deep link: nothing behind it
  })

  // The URL the app was cold-started with (tapping a link while closed).
  App.getLaunchUrl().then((launch) => {
    if (launch?.url) navigate(pathFromDeepLink(launch.url), { replace: true })
  }).catch(() => {})

  // Notification taps and token rotation (Firebase). A missing Firebase
  // config on this build must not break the rest of the shell.
  let detachPush = () => {}
  try {
    const { attachNativePush } = await import('./nativePush')
    detachPush = await attachNativePush({ navigate })
  } catch (error) {
    console.error('[push] native listeners unavailable:', error)
  }

  return () => {
    themeObserver.disconnect()
    urlOpen.remove()
    back.remove()
    detachPush()
  }
}
