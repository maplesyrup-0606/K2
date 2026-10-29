import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

const AUTO_HIDE_MS = 10000

// Rare, temporary nudge after a post. Sits left of the FAB so neither blocks
// the other; the Profile page link is the permanent way in.
export default function FeedbackPrompt({ onDismiss }) {
  // Don't pull the link out from under someone reaching for it (WCAG 2.2.1).
  const [engaged, setEngaged] = useState(false)

  useEffect(() => {
    if (engaged) return undefined
    const timer = setTimeout(onDismiss, AUTO_HIDE_MS)
    return () => clearTimeout(timer)
  }, [onDismiss, engaged])

  return (
    <div
      role="status"
      onMouseEnter={() => setEngaged(true)}
      onFocus={() => setEngaged(true)}
      onTouchStart={() => setEngaged(true)}
      className="fixed bottom-20 sm:bottom-6 left-4 right-24 max-w-sm z-30 flex items-center gap-2 rounded-2xl border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 shadow-lg shadow-stone-900/10 dark:shadow-black/40 pl-4 pr-2 py-2"
    >
      <span className="flex-1 text-sm text-stone-700 dark:text-stone-300">Posted. How's K2 so far?</span>
      <Link
        to="/feedback"
        state={{ from: '/' }}
        className="shrink-0 py-3 text-sm font-medium text-violet-600 dark:text-violet-400 hover:underline"
      >
        Give feedback
      </Link>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="shrink-0 w-11 h-11 inline-flex items-center justify-center text-stone-400 dark:text-stone-500 hover:text-stone-700 dark:hover:text-stone-300"
      >
        ✕
      </button>
    </div>
  )
}
