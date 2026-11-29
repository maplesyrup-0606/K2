import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  isPushSupported,
  isStandalone,
  isIOS,
  getPushSubscriptionState,
  subscribeToPush,
  unsubscribeFromPush,
} from '../lib/push'

// The push-notification switch for this device. Returns null where push is
// not possible at all; on iOS in the browser it explains the home-screen
// install requirement instead of a switch.
export default function PushToggle() {
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!isPushSupported()) return
    let cancelled = false
    getPushSubscriptionState().then((state) => {
      if (!cancelled) setEnabled(state)
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (isIOS() && !isStandalone() && !isPushSupported()) {
    return (
      <p className="text-sm text-stone-500 dark:text-stone-400">
        Install K2 to your home screen to enable notifications.{' '}
        <Link to="/install" className="text-violet-600 dark:text-violet-400 hover:underline">
          How to install
        </Link>
      </p>
    )
  }
  if (!isPushSupported()) return null

  async function toggle() {
    if (busy) return
    setBusy(true)
    const success = enabled ? await unsubscribeFromPush() : await subscribeToPush()
    if (success) setEnabled(!enabled)
    setBusy(false)
  }

  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm text-stone-800 dark:text-stone-200">Push notifications</span>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label="Push notifications"
        onClick={toggle}
        disabled={busy}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
          enabled ? 'bg-violet-600' : 'bg-stone-300 dark:bg-stone-700'
        }`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
            enabled ? 'translate-x-5' : 'translate-x-0.5'
          }`}
        />
      </button>
    </div>
  )
}
