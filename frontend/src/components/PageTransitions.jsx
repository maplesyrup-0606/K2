import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { BackContext } from '../lib/backContext'
import { isRootPath } from '../lib/navigation'
import { haptic } from '../lib/haptics'

// Native-feeling navigation for the web view (and, as a side effect, the
// mobile web): pushed pages slide in from the right, going back slides the
// current page out to the right, tab switches cross-fade, and dragging from
// the left edge pulls the page along with the finger and goes back when
// released far or fast enough. All of it is CSS (index.css) plus a little
// touch tracking; no page component has to know.

const EDGE_PX = 28            // how close to the left edge a swipe must start
const DECIDE_PX = 8           // movement before we decide horizontal vs vertical
const COMMIT_RATIO = 0.3      // drag past this fraction of the width = go back
const COMMIT_VELOCITY = 0.45  // or faster than this (px per ms)
const SETTLE_MS = 240

export default function PageTransitions({ username, children }) {
  const location = useLocation()
  const navigationType = useNavigationType()
  const navigate = useNavigate()
  const pageRef = useRef(null)
  const [exiting, setExiting] = useState(false)

  const atRoot = isRootPath(location.pathname, username)
  // POP = browser/back button/our own back(): the previous page comes in
  // from the left. PUSH to a tab root cross-fades; PUSH anywhere else slides.
  const enterClass = navigationType === 'POP'
    ? 'page-enter-back'
    : atRoot ? 'page-enter-fade' : 'page-enter-forward'

  const back = () => {
    if (exiting) return
    setExiting(true)
  }

  function onExitAnimationEnd(event) {
    if (event.target !== pageRef.current || !exiting) return
    setExiting(false)
    navigate(-1)
  }

  // Edge swipe-back. Listeners live on the page element itself so a modal
  // (position: fixed, rendered inside the page) still receives touches; we
  // skip swipes that start inside one.
  useEffect(() => {
    const page = pageRef.current
    if (!page || atRoot) return
    let startX = 0
    let startY = 0
    let startedAt = 0
    let width = 0
    let tracking = false
    let horizontal = false
    let settling = false

    const reset = () => {
      page.classList.remove('page-dragging')
      page.style.transition = ''
      page.style.transform = ''
      page.style.removeProperty('--swipe')
    }

    function onTouchStart(event) {
      if (settling || event.touches.length !== 1) return
      const touch = event.touches[0]
      if (touch.clientX > EDGE_PX) return
      if (event.target.closest('.fixed, [data-no-swipe-back]')) return
      startX = touch.clientX
      startY = touch.clientY
      startedAt = performance.now()
      width = page.clientWidth
      tracking = true
      horizontal = false
    }

    function onTouchMove(event) {
      if (!tracking) return
      const touch = event.touches[0]
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      if (!horizontal) {
        if (Math.abs(dx) < DECIDE_PX && Math.abs(dy) < DECIDE_PX) return
        if (Math.abs(dy) > Math.abs(dx)) {
          tracking = false
          return
        }
        horizontal = true
        page.classList.add('page-dragging')
        page.style.transition = 'none'
      }
      const offset = Math.max(0, dx)
      page.style.transform = `translateX(${offset}px)`
      page.style.setProperty('--swipe', (offset / width).toFixed(3))
      if (event.cancelable) event.preventDefault()
    }

    function onTouchEnd(event) {
      if (!tracking) return
      tracking = false
      if (!horizontal) return
      const touch = event.changedTouches[0]
      const dx = Math.max(0, touch.clientX - startX)
      const elapsed = Math.max(1, performance.now() - startedAt)
      const commit = dx > width * COMMIT_RATIO || dx / elapsed > COMMIT_VELOCITY
      settling = true
      page.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`
      page.style.transform = commit ? `translateX(${width}px)` : 'translateX(0)'
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        page.removeEventListener('transitionend', finish)
        settling = false
        if (commit) {
          haptic('light')
          navigate(-1)
        } else {
          reset()
        }
      }
      page.addEventListener('transitionend', finish)
      setTimeout(finish, SETTLE_MS + 60)
    }

    page.addEventListener('touchstart', onTouchStart, { passive: true })
    page.addEventListener('touchmove', onTouchMove, { passive: false })
    page.addEventListener('touchend', onTouchEnd)
    page.addEventListener('touchcancel', onTouchEnd)
    return () => {
      page.removeEventListener('touchstart', onTouchStart)
      page.removeEventListener('touchmove', onTouchMove)
      page.removeEventListener('touchend', onTouchEnd)
      page.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [atRoot, location.pathname, navigate])

  return (
    <BackContext.Provider value={back}>
      {/* Keyed by pathname: a new page remounts the wrapper and replays the
          enter animation; query-string changes (profile tabs) don't. */}
      <div
        key={location.pathname}
        ref={pageRef}
        className={`page ${exiting ? 'page-exit-right' : enterClass}`}
        onAnimationEnd={onExitAnimationEnd}
      >
        {children}
      </div>
    </BackContext.Provider>
  )
}
