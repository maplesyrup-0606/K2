import { createContext, useContext, useEffect, useRef } from 'react'

// Pages in the view stack stay mounted while covered, so they never
// re-run their mount effects on the way back. `useOnResume(fn)` is the
// substitute for "viewWillAppear": fn runs when the page becomes the top
// of the stack again (not on first mount). Provided per layer by
// components/ViewStack; a no-op outside it.
export const ResumeContext = createContext(null)

export function useOnResume(fn) {
  const subscribe = useContext(ResumeContext)
  const latest = useRef(fn)
  useEffect(() => {
    latest.current = fn
  }, [fn])
  useEffect(() => {
    if (!subscribe) return undefined
    return subscribe(() => latest.current())
  }, [subscribe])
}
