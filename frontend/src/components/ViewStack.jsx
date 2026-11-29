import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { BackContext } from '../lib/backContext'
import { ResumeContext, ViewStateContext } from '../lib/viewLifecycle'
import { isRootPath } from '../lib/navigation'
import { haptic } from '../lib/haptics'

// A navigation stack on top of react-router, so the web view moves like a
// native app: pushing a page slides it in over the previous one, which
// stays mounted underneath (shifted left and dimmed, scrolled where you
// left it); going back — header button, browser history, or dragging from
// the left edge — slides the top page away and reveals the real previous
// screen, then restores its scroll position.
//
// All programmatic motion is a CSS transition on `transform`/`opacity`, so
// it runs on the compositor thread and keeps moving even while JavaScript
// is busy (a React commit, an image decode). JavaScript only touches the
// transform while a finger is actually dragging. A page that is moving is a
// viewport-sized clipped box; it joins document flow once settled, so the
// browser never rasterises more than one screen per layer.

const EDGE_PX = 28            // swipe must start this close to the left edge
const DECIDE_PX = 8           // movement before deciding horizontal vs vertical
const COMMIT_RATIO = 0.3      // release past this fraction of the width = back
const COMMIT_VELOCITY = 0.45  // or faster than this, px per ms
const UNDERLAY_SHIFT = 0.3    // how far the page beneath parallaxes
const UNDERLAY_DIM = 0.22
const MAX_DEPTH = 8
const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)'
const PUSH_MS = 400
const POP_MS = 320
const RELEASE_MS = 220
const FADE_MS = 160

// While any page is sliding or being dragged, <html> carries .k2-moving so
// index.css can suspend effects that are expensive to repaint every frame
// (the frosted header and tab bar).
let movingCount = 0
function setGlobalMoving(active) {
  movingCount = Math.max(0, movingCount + (active ? 1 : -1))
  document.documentElement.classList.toggle('k2-moving', movingCount > 0)
}

// Starts a transition from the element's current values to `to` (a map of
// style properties), with a timeout fallback in case transitionend never
// fires (value unchanged, element detached). Returns a cancel function.
function transitionTo(element, to, ms, done) {
  if (!element) {
    done?.()
    return () => {}
  }
  // Flush the current values so the browser transitions from them.
  element.getBoundingClientRect()
  const properties = Object.keys(to)
  element.style.willChange = properties.join(', ')
  element.style.transition = properties.map((property) => `${property} ${ms}ms ${EASE}`).join(', ')
  Object.assign(element.style, to)
  let finished = false
  let timer = 0
  const finish = (event) => {
    if (finished || (event && event.target !== element)) return
    finished = true
    element.removeEventListener('transitionend', finish)
    clearTimeout(timer)
    element.style.transition = ''
    element.style.willChange = ''
    done?.()
  }
  element.addEventListener('transitionend', finish)
  timer = setTimeout(finish, ms + 60)
  // Cancel: true when the transition was still running.
  return () => {
    if (finished) return false
    finished = true
    element.removeEventListener('transitionend', finish)
    clearTimeout(timer)
    element.style.transition = ''
    element.style.willChange = ''
    return true
  }
}

function freeze(element) {
  if (element) element.style.transition = 'none'
}

// The next stack given the router's latest location. Roots (tabs) never
// stack: landing on one resets to a single entry.
function nextStack(entries, location, navigationType, username) {
  const entry = { key: location.key, location, root: isRootPath(location.pathname, username) }
  if (navigationType === 'POP') {
    const index = entries.findIndex((candidate) => candidate.key === location.key)
    return index >= 0 ? entries.slice(0, index + 1) : [entry]
  }
  if (navigationType === 'REPLACE') {
    const current = entries[entries.length - 1]
    // Same page, new query/hash (profile tabs, filters): keep the page
    // mounted and just hand it the new location — no remount, no flash.
    if (current.location.pathname === location.pathname) {
      return [...entries.slice(0, -1), { ...current, location }]
    }
    return [...entries.slice(0, -1), entry]
  }
  if (entry.root) return [entry]
  return [...entries, entry].slice(-MAX_DEPTH)
}

export default function ViewStack({ username, renderRoutes }) {
  const location = useLocation()
  const navigationType = useNavigationType()
  const navigate = useNavigate()

  // "Adjusting state during render": the stack is derived from the sequence
  // of locations, so it updates in the same render the location changes.
  // Entries that drop off the stack move to `leaving` until their exit
  // transition has played.
  const [entries, setEntries] = useState(() => [
    { key: location.key, location, root: isRootPath(location.pathname, username) },
  ])
  const [leaving, setLeaving] = useState([])
  const [seenKey, setSeenKey] = useState(location.key)
  const [popping, setPopping] = useState(false)
  // Set by a committed swipe just before it navigates (same batch): that
  // page is already off screen and needs no exit transition.
  const [swipedOut, setSwipedOut] = useState(null)
  if (seenKey !== location.key) {
    setSeenKey(location.key)
    setPopping(navigationType === 'POP')
    const next = nextStack(entries, location, navigationType, username)
    const removed = entries.filter((entry) => !next.some((kept) => kept.key === entry.key))
    const animated = removed.filter((entry) => entry.key !== swipedOut)
    if (swipedOut) setSwipedOut(null)
    setEntries(next)
    if (animated.length) setLeaving((queue) => [...queue, ...animated])
  }

  const top = entries[entries.length - 1]
  const scrollByKey = useRef(new Map())
  const previousTopKey = useRef(top.key)

  useLayoutEffect(() => {
    if (previousTopKey.current === top.key) return
    const covered = previousTopKey.current
    previousTopKey.current = top.key
    if (!popping) {
      // Pushing: remember where the covered page was; the new page starts
      // at the top. (A returning page restores its own offset once it has
      // settled back into document flow — see Layer.)
      scrollByKey.current.set(covered, window.scrollY)
      window.scrollTo(0, 0)
    }
  }, [top.key, popping])

  const removeLeaving = useCallback((key) => {
    setLeaving((queue) => queue.filter((entry) => entry.key !== key))
  }, [])

  const back = () => navigate(-1)

  return (
    <BackContext.Provider value={back}>
      {entries.map((entry, index) => (
        <Layer
          key={entry.key}
          entry={entry}
          role={index === entries.length - 1 ? 'top' : index === entries.length - 2 ? 'under' : 'hidden'}
          canSwipeBack={entries.length > 1}
          scrollByKey={scrollByKey}
          onSwipeBack={() => {
            setSwipedOut(entry.key)
            haptic('light')
            navigate(-1)
          }}
        >
          {renderRoutes(entry.location)}
        </Layer>
      ))}
      {leaving.map((entry) => (
        <Layer key={`leaving-${entry.key}`} entry={entry} role="leaving" scrollByKey={scrollByKey} onLeft={removeLeaving}>
          {renderRoutes(entry.location)}
        </Layer>
      ))}
    </BackContext.Provider>
  )
}

function Layer({ entry, role, canSwipeBack = false, scrollByKey, onSwipeBack, onLeft, children }) {
  const ref = useRef(null)
  const innerRef = useRef(null)
  const dimRef = useRef(null)
  const slide = !entry.root
  const isTop = role === 'top'
  const isUnder = role === 'under'
  const isLeaving = role === 'leaving'

  // Role changes are detected during render so the clipped-box layout
  // applies in the same commit as the transition that needs it.
  const [prevRole, setPrevRole] = useState(role)
  const [entering, setEntering] = useState(isTop && slide)
  const [returning, setReturning] = useState(false)
  if (prevRole !== role) {
    setPrevRole(role)
    if (isTop && prevRole === 'under') setReturning(true)
  }
  const moving = entering || returning

  // The page's scroll offset while it is on top, for the leaving overlay.
  const lastScroll = useRef(0)
  useEffect(() => {
    if (!isTop) return
    const remember = () => {
      lastScroll.current = window.scrollY
    }
    remember()
    window.addEventListener('scroll', remember, { passive: true })
    return () => window.removeEventListener('scroll', remember)
  }, [isTop])

  // A clipped box shows the page at the scroll offset it had.
  const clipped = isUnder || isLeaving || (isTop && moving)
  useLayoutEffect(() => {
    const inner = innerRef.current
    if (!inner) return
    const offset = isLeaving ? lastScroll.current : scrollByKey.current.get(entry.key) ?? 0
    inner.style.transform = clipped ? `translateY(-${offset}px)` : ''
  }, [clipped, isLeaving, entry.key, scrollByKey])

  // ── Entering (push): slide in from the right ───────────────────────────
  useLayoutEffect(() => {
    if (!entering) return
    const element = ref.current
    freeze(element)
    element.style.transform = 'translateX(100%)'
    setGlobalMoving(true)
    const cancel = transitionTo(element, { transform: 'translateX(0px)' }, PUSH_MS, () => {
      setGlobalMoving(false)
      element.style.transform = ''
      setEntering(false) // joins document flow; window is already at 0
    })
    return () => {
      if (cancel()) setGlobalMoving(false)
    }
  }, [entering])

  // ── Underneath: parallax away as the new page covers it ────────────────
  useLayoutEffect(() => {
    if (!isUnder) return
    const element = ref.current
    const dim = dimRef.current
    if (!element.style.transform) element.style.transform = 'translateX(0px)'
    const stopDim = transitionTo(dim, { opacity: String(UNDERLAY_DIM) }, PUSH_MS)
    const stopShift = transitionTo(element, { transform: `translateX(-${UNDERLAY_SHIFT * 100}%)` }, PUSH_MS)
    return () => {
      stopDim()
      stopShift()
    }
  }, [isUnder])

  // ── Returning (pop): slide back from -30% to 0, then settle ────────────
  useLayoutEffect(() => {
    if (!returning) return
    const element = ref.current
    const settle = () => {
      setGlobalMoving(false)
      setReturning(false)
      element.style.transform = ''
      window.scrollTo(0, scrollByKey.current.get(entry.key) ?? 0)
    }
    const current = element.style.transform
    if (!current || /translateX\(0(px|%)?\)/.test(current)) {
      settle()
      return undefined
    }
    setGlobalMoving(true)
    const cancel = transitionTo(element, { transform: 'translateX(0px)' }, POP_MS, settle)
    return () => {
      if (cancel()) setGlobalMoving(false)
    }
  }, [returning, entry.key, scrollByKey])

  // ── Leaving: slide out to the right (or fade, for a root) ──────────────
  useLayoutEffect(() => {
    if (!isLeaving) return
    const element = ref.current
    setGlobalMoving(true)
    const finish = () => {
      setGlobalMoving(false)
      onLeft(entry.key)
    }
    const cancel = slide
      ? transitionTo(element, { transform: 'translateX(100%)' }, POP_MS, finish)
      : transitionTo(element, { opacity: '0' }, FADE_MS, finish)
    return () => {
      if (cancel()) setGlobalMoving(false)
    }
  }, [isLeaving, slide, entry.key, onLeft])

  // ── "Resumed" listeners (lib/viewLifecycle) ─────────────────────────────
  const resumeListeners = useRef(new Set())
  const wasTop = useRef(isTop)
  const subscribeResume = useCallback((listener) => {
    resumeListeners.current.add(listener)
    return () => resumeListeners.current.delete(listener)
  }, [])
  useEffect(() => {
    if (isTop && !wasTop.current) resumeListeners.current.forEach((listener) => listener())
    wasTop.current = isTop
  }, [isTop])

  // ── Edge swipe-back: the finger drives the transforms directly ─────────
  useEffect(() => {
    const element = ref.current
    if (!element || !isTop || !canSwipeBack || !slide || moving) return
    const width = element.clientWidth
    let startX = 0
    let startY = 0
    let startedAt = 0
    let tracking = false
    let horizontal = false
    let settling = false
    let under = null
    let dim = null

    function place(dx) {
      const progress = 1 - Math.min(dx / width, 1)
      element.style.transform = `translateX(${dx}px)`
      if (under) under.style.transform = `translateX(${-UNDERLAY_SHIFT * width * progress}px)`
      if (dim) dim.style.opacity = String(UNDERLAY_DIM * progress)
    }

    function onTouchStart(event) {
      if (settling || event.touches.length !== 1) return
      const touch = event.touches[0]
      if (touch.clientX > EDGE_PX) return
      if (event.target.closest('.fixed, [data-no-swipe-back]')) return
      startX = touch.clientX
      startY = touch.clientY
      startedAt = performance.now()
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
        under = document.querySelector('[data-view-under]')
        dim = under?.querySelector('[data-view-dim]') ?? null
        element.dataset.dragging = 'true'
        element.style.willChange = 'transform'
        freeze(element)
        freeze(under)
        freeze(dim)
        setGlobalMoving(true)
      }
      place(Math.max(0, dx))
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
      delete element.dataset.dragging
      const target = commit ? width : 0
      const underTarget = commit ? 0 : -UNDERLAY_SHIFT * width
      transitionTo(under, { transform: `translateX(${underTarget}px)` }, RELEASE_MS)
      transitionTo(dim, { opacity: String(commit ? 0 : UNDERLAY_DIM) }, RELEASE_MS)
      transitionTo(element, { transform: `translateX(${target}px)` }, RELEASE_MS, () => {
        settling = false
        setGlobalMoving(false)
        if (commit) onSwipeBack()
        else element.style.transform = ''
      })
    }

    element.addEventListener('touchstart', onTouchStart, { passive: true })
    element.addEventListener('touchmove', onTouchMove, { passive: false })
    element.addEventListener('touchend', onTouchEnd)
    element.addEventListener('touchcancel', onTouchEnd)
    return () => {
      element.removeEventListener('touchstart', onTouchStart)
      element.removeEventListener('touchmove', onTouchMove)
      element.removeEventListener('touchend', onTouchEnd)
      element.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [isTop, canSwipeBack, slide, moving, onSwipeBack])

  // No z-index on the settled top page on purpose: a z-index would make it
  // a stacking context and trap its own fixed sheets (z-50) beneath the tab
  // bar (z-40). It paints above the under layer by DOM order.
  const className = isLeaving
    ? 'view-layer view-top fixed inset-0 z-20 overflow-hidden pointer-events-none bg-stone-50 dark:bg-stone-950'
    : isTop && moving
      ? 'view-layer view-top fixed inset-0 z-10 overflow-hidden bg-stone-50 dark:bg-stone-950'
      : isTop
        ? 'view-layer view-top relative min-h-dvh bg-stone-50 dark:bg-stone-950'
        : 'view-layer fixed inset-0 z-0 overflow-hidden pointer-events-none bg-stone-50 dark:bg-stone-950'

  return (
    <div
      ref={ref}
      hidden={role === 'hidden'}
      aria-hidden={isTop ? undefined : 'true'}
      data-view-top={isTop ? entry.key : undefined}
      data-view-under={isUnder ? entry.key : undefined}
      className={className}
    >
      <ViewStateContext.Provider value={!moving}>
        <ResumeContext.Provider value={subscribeResume}>
          <div ref={innerRef}>{children}</div>
        </ResumeContext.Provider>
      </ViewStateContext.Provider>
      {isUnder && <div ref={dimRef} data-view-dim="" className="absolute inset-0 bg-black opacity-0 pointer-events-none" />}
    </div>
  )
}
