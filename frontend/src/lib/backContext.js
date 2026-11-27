import { createContext, useContext } from 'react'

// Provided by components/PageTransitions. The value is a function that
// animates the current page out and then navigates back; null outside the
// provider (callers fall back to navigate(-1)).
export const BackContext = createContext(null)

export function useAnimatedBack() {
  return useContext(BackContext)
}
