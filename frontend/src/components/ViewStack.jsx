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

// Window scroll offset of each page, by history key. Written during render
// the moment a navigation is detected (before the DOM changes and the browser
// clamps the scroll), read when a page comes back to the top.
const scrollPositions = new Map()

// ── Tabs and stacks ─────────────────────────────────────────────────────────
// Each root path (a tab: feed, plans, your profile, login) owns a stack of
// entries. Switching tabs hides one stack and shows another, so a tab's page
// stays mounted with its data and scroll position: no remount, no flash.
// Tapping a tab resets that tab to its root (its root page keeps its key, so
// it is not remounted either); pushed pages slide out if they were visible.

function emptyState(location, username) {
  const tab = location.pathname
  return { tabs: { [tab]: [{ key: location.key, location, root: isRootPath(location.pathname, username) }] }, order: [tab], active: tab, username }
}

function findEntry(state, key) {
  for (const tab of state.order) {
    const index = state.tabs[tab].findIndex((entry) => entry.key === key)
    if (index >= 0) return { tab, index }
  }
  return null
}

// Returns { next, removed } where removed lists entries that left a visible
// stack and should animate out.
function reduceNavigation(state, location, navigationType, username) {
  const entry = { key: location.key, location, root: isRootPath(location.pathname, username) }
  const activeStack = state.tabs[state.active]
  const found = findEntry(state, location.key)
  if (found) {
    // Browser/history back or forward to a page we still have.
    const stack = state.tabs[found.tab]
    const kept = stack.slice(0, found.index + 1)
    const removed = found.tab === state.active ? stack.slice(found.index + 1) : []
    return { next: { ...state, tabs: { ...state.tabs, [found.tab]: kept }, active: found.tab }, removed }
  }
  if (navigationType === 'REPLACE' && !entry.root) {
    const top = activeStack[activeStack.length - 1]
    // Same page, new query/hash (profile tabs, filters): keep it mounted.
    const replacement = top.location.pathname === location.pathname ? { ...top, location } : entry
    return { next: { ...state, tabs: { ...state.tabs, [state.active]: [...activeStack.slice(0, -1), replacement] } }, removed: [] }
  }
  if (entry.root) {
    const tab = location.pathname
    const existing = state.tabs[tab]
    const sameTab = tab === state.active
    // Keep the root page (same key) and drop whatever was pushed over it.
    const rootEntry = existing ? { ...existing[0], location } : entry
    const removed = sameTab && existing ? existing.slice(1) : []
    const tabs = { ...state.tabs, [tab]: [rootEntry] }
    let order = state.order.includes(tab) ? state.order : [...state.order, tab]
    // A REPLACE onto a root (e.g. login -> feed) retires the tab it replaced.
    if (navigationType === 'REPLACE' && !sameTab && state.active !== tab) {
      delete tabs[state.active]
      order = order.filter((candidate) => candidate !== state.active)
    }
    return { next: { ...state, tabs, order, active: tab }, removed }
  }
  // Cap the depth but never drop the tab's root (index 0).
  const kept = [activeStack[0], ...[...activeStack.slice(1), entry].slice(-(MAX_DEPTH - 1))]
  return { next: { ...state, tabs: { ...state.tabs, [state.active]: kept } }, removed: [] }
}

export default function ViewStack({ username, renderRoutes }) {
  const location = useLocation()
  const navigationType = useNavigationType()
  const navigate = useNavigate()

  // "Adjusting state during render": the stacks are derived from the sequence
  // of locations, so they update in the same render the location changes.
  // Entries that drop off a visible stack move to `leaving` until their exit
  // transition has played.
  const [state, setState] = useState(() => emptyState(location, username))
  const [leaving, setLeaving] = useState([])
  const [seenKey, setSeenKey] = useState(location.key)
  // Set by a committed swipe just before it navigates (same batch): that
  // page is already off screen and needs no exit transition.
  const [swipedOut, setSwipedOut] = useState(null)
  if (state.username !== username) {
    // Signed in or out: every mounted page belongs to the old session.
    setState(emptyState(location, username))
    setSeenKey(location.key)
  } else if (seenKey !== location.key) {
    // The page being left is still laid out: record where it was.
    const leavingStack = state.tabs[state.active]
    scrollPositions.set(leavingStack[leavingStack.length - 1].key, window.scrollY)
    setSeenKey(location.key)
    const { next, removed } = reduceNavigation(state, location, navigationType, username)
    const animated = removed.filter((entry) => entry.key !== swipedOut)
    if (swipedOut) setSwipedOut(null)
    setState(next)
    if (animated.length) setLeaving((queue) => [...queue, ...animated])
  }

  const activeStack = state.tabs[state.active]
  const top = activeStack[activeStack.length - 1]
  const previousTopKey = useRef(top.key)

  useLayoutEffect(() => {
    if (previousTopKey.current === top.key) return
    previousTopKey.current = top.key
    // Land on the new top where it was last (0 for a fresh push; a page
    // sliding back re-settles itself once its transition ends).
    window.scrollTo(0, scrollPositions.get(top.key) ?? 0)
  }, [top.key])

  const removeLeaving = useCallback((key) => {
    setLeaving((queue) => queue.filter((entry) => entry.key !== key))
  }, [])

  const back = () => navigate(-1)

  return (
    <BackContext.Provider value={back}>
      {state.order.map((tab) => {
        const stack = state.tabs[tab]
        const isActive = tab === state.active
        return stack.map((entry, index) => (
          <Layer
            key={entry.key}
            entry={entry}
            role={!isActive ? 'hidden' : index === stack.length - 1 ? 'top' : index === stack.length - 2 ? 'under' : 'hidden'}
            canSwipeBack={isActive && stack.length > 1}
            onSwipeBack={() => {
              setSwipedOut(entry.key)
              haptic('light')
              navigate(-1)
            }}
          >
            {renderRoutes(entry.location)}
          </Layer>
        ))
      })}
      {leaving.map((entry) => (
        <Layer key={`leaving-${entry.key}`} entry={entry} role="leaving" onLeft={removeLeaving}>
          {renderRoutes(entry.location)}
        </Layer>
      ))}
    </BackContext.Provider>
  )
}

function Layer({ entry, role, canSwipeBack = false, onSwipeBack, onLeft, children }) {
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
    const offset = isLeaving ? lastScroll.current : scrollPositions.get(entry.key) ?? 0
    inner.style.transform = clipped ? `translateY(-${offset}px)` : ''
  }, [clipped, isLeaving, entry.key])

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
      window.scrollTo(0, scrollPositions.get(entry.key) ?? 0)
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
  }, [returning, entry.key])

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
