import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, animate, motion, useIsPresent, useMotionValue } from 'motion/react'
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
// Every entry renders at a stable position keyed by its history key, so a
// page keeps its component state (fetched data, scroll, form input) as it
// changes role between top, underneath and hidden. A page that is moving
// (entering, returning, leaving) is a viewport-sized clipped box, so the
// browser only ever rasterises one screen's worth of pixels per layer; it
// joins normal document flow and scrolls the window once it has settled.

const EDGE_PX = 28            // swipe must start this close to the left edge
const DECIDE_PX = 8           // movement before deciding horizontal vs vertical
const COMMIT_RATIO = 0.3      // release past this fraction of the width = back
const COMMIT_VELOCITY = 0.45  // or faster than this, px per ms
const UNDERLAY_SHIFT = 0.3    // how far the page beneath parallaxes
const UNDERLAY_DIM = 0.22
const MAX_DEPTH = 8
const IOS_EASE = [0.32, 0.72, 0, 1]
const PUSH = { duration: 0.4, ease: IOS_EASE }
const POP = { duration: 0.32, ease: IOS_EASE }
const FADE = { duration: 0.16, ease: 'easeOut' }

function viewportWidth() {
  return typeof window === 'undefined' ? 390 : window.innerWidth
}

// While any page is sliding or being dragged, <html> carries .k2-moving so
// index.css can suspend effects that are expensive to repaint every frame
// (the frosted header and tab bar). Counted, since a push and the previous
// page's parallax overlap.
let movingCount = 0
function setGlobalMoving(active) {
  movingCount = Math.max(0, movingCount + (active ? 1 : -1))
  document.documentElement.classList.toggle('k2-moving', movingCount > 0)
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
  const [entries, setEntries] = useState(() => [
    { key: location.key, location, root: isRootPath(location.pathname, username) },
  ])
  const [seenKey, setSeenKey] = useState(location.key)
  const [popping, setPopping] = useState(false)
  if (seenKey !== location.key) {
    setSeenKey(location.key)
    setEntries((current) => nextStack(current, location, navigationType, username))
    setPopping(navigationType === 'POP')
  }

  const top = entries[entries.length - 1]
  // Shared between layers, read only inside effects: each page's motion
  // value (so the page beneath can follow the top one) and the window
  // scroll offset each page had when it was covered.
  const motionByKey = useRef(new Map())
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

  const width = viewportWidth()
  const back = () => navigate(-1)

  return (
    <BackContext.Provider value={back}>
      <AnimatePresence initial={false} mode="sync">
        {entries.map((entry, index) => (
          <Layer
            key={entry.key}
            entry={entry}
            role={index === entries.length - 1 ? 'top' : index === entries.length - 2 ? 'under' : 'hidden'}
            topKey={top.key}
            width={width}
            canSwipeBack={entries.length > 1}
            motionByKey={motionByKey}
            scrollByKey={scrollByKey}
            onSwipeBack={() => {
              haptic('light')
              navigate(-1)
            }}
          >
            {renderRoutes(entry.location)}
          </Layer>
        ))}
      </AnimatePresence>
    </BackContext.Provider>
  )
}

function Layer({ entry, role, topKey, width, canSwipeBack, motionByKey, scrollByKey, onSwipeBack, children }) {
  const ref = useRef(null)
  const innerRef = useRef(null)
  const x = useMotionValue(0)
  const dim = useMotionValue(0)
  const slide = !entry.root
  // False while AnimatePresence is playing this page's exit. A leaving page
  // must not stay in document flow: the page returning to the top is in
  // flow too, and the two would stack vertically.
  const isPresent = useIsPresent()
  const isTop = role === 'top' && isPresent
  const isUnder = role === 'under'
  const isLeaving = !isPresent
  // True from mount (a pushed page sliding in) or from regaining the top (a
  // page sliding back) until that motion completes. While moving, the page
  // is a clipped viewport-sized box rather than the whole document.
  const [moving, setMoving] = useState(slide)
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

  // Registry of motion values, filled in layout effects so it is complete
  // before any sibling's passive effect subscribes.
  useLayoutEffect(() => {
    const registry = motionByKey.current
    registry.set(entry.key, x)
    return () => {
      registry.delete(entry.key)
    }
  }, [entry.key, x, motionByKey])

  // While underneath: follow the top page's offset (parallax + dim).
  useEffect(() => {
    if (!isUnder) return
    const topX = motionByKey.current.get(topKey)
    if (!topX) return
    const follow = (value) => {
      const progress = 1 - Math.min(value / width, 1)
      x.set(-UNDERLAY_SHIFT * width * progress)
      dim.set(UNDERLAY_DIM * progress)
    }
    follow(topX.get())
    return topX.on('change', follow)
  }, [isUnder, topKey, width, x, dim, motionByKey])

  // A clipped box shows the page at the scroll offset it had: underneath,
  // while leaving, and while sliding back to the top. In flow, no offset.
  const offsetWhileClipped = isUnder || (isTop && moving)
  useLayoutEffect(() => {
    const inner = innerRef.current
    if (!inner) return
    if (isLeaving) inner.style.transform = `translateY(-${lastScroll.current}px)`
    else if (offsetWhileClipped) inner.style.transform = `translateY(-${scrollByKey.current.get(entry.key) ?? 0}px)`
    else inner.style.transform = ''
  }, [isLeaving, offsetWhileClipped, entry.key, scrollByKey])

  // Regaining the top after a pop: slide home from the parallax offset.
  // Decided during render (the sanctioned "adjust state from props"
  // pattern) so the clipped-box layout applies in the same commit; the
  // effect below only runs the animation. Explicit animation, because the
  // `animate` prop's x target was already 0 from the original push and
  // motion won't restart for an unchanged target.
  const [prevIsTop, setPrevIsTop] = useState(isTop)
  const [returning, setReturning] = useState(false)
  if (prevIsTop !== isTop) {
    setPrevIsTop(isTop)
    if (isTop && x.get() !== 0) {
      setMoving(true)
      setReturning(true)
    }
  }
  useEffect(() => {
    if (!returning) return
    setGlobalMoving(true)
    const controls = animate(x, 0, POP)
    controls.then(() => {
      setGlobalMoving(false)
      setReturning(false)
      setMoving(false)
      // Back in document flow: restore the offset the page had when covered.
      window.scrollTo(0, scrollByKey.current.get(entry.key) ?? 0)
    })
    return () => controls.stop()
  }, [returning, x, entry.key, scrollByKey])

  // "Resumed" listeners (lib/viewLifecycle): pages refresh quietly when they
  // come back to the top after being covered.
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

  // Edge swipe-back on the top page, driving its own motion value so a
  // release mid-drag simply continues the motion.
  useEffect(() => {
    const element = ref.current
    if (!element || !isTop || !canSwipeBack || !slide || moving) return
    let startX = 0
    let startY = 0
    let startedAt = 0
    let tracking = false
    let horizontal = false
    let settling = false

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
        element.dataset.dragging = 'true'
        setGlobalMoving(true)
      }
      x.set(Math.max(0, dx))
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
      if (commit) {
        animate(x, width, { duration: 0.22, ease: IOS_EASE }).then(() => {
          settling = false
          setGlobalMoving(false)
          onSwipeBack()
        })
      } else {
        animate(x, 0, { type: 'spring', stiffness: 420, damping: 38 }).then(() => {
          settling = false
          setGlobalMoving(false)
        })
      }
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
  }, [isTop, canSwipeBack, slide, moving, width, x, onSwipeBack])

  // No z-index on the settled top page on purpose: a z-index would make it
  // a stacking context and trap its own fixed sheets (z-50) beneath the tab
  // bar (z-40). It paints above the under layer by DOM order.
  const className = isLeaving
    ? 'view-top fixed inset-0 z-20 overflow-hidden pointer-events-none bg-stone-50 dark:bg-stone-950'
    : isTop && moving
      ? 'view-top fixed inset-0 z-10 overflow-hidden bg-stone-50 dark:bg-stone-950'
      : isTop
        ? 'view-top relative min-h-dvh bg-stone-50 dark:bg-stone-950'
        : 'fixed inset-0 z-0 overflow-hidden pointer-events-none bg-stone-50 dark:bg-stone-950'

  return (
    <motion.div
      ref={ref}
      hidden={role === 'hidden'}
      aria-hidden={isTop ? undefined : 'true'}
      data-view-top={isTop ? entry.key : undefined}
      data-view-under={isUnder ? entry.key : undefined}
      style={{ x }}
      className={className}
      initial={slide ? { x: width } : { opacity: 0 }}
      // Only the top page has its x animated by props; underneath, x follows
      // the top page via the subscription above (so no x here, or motion
      // would fight it). Opacity must stay explicit in every role: dropping
      // the animate prop would send a root page back to its initial 0.
      animate={isTop && slide ? { x: 0, opacity: 1 } : { opacity: 1 }}
      exit={slide ? { x: width, transition: POP } : { opacity: 0, transition: FADE }}
      transition={slide ? PUSH : FADE}
      onAnimationStart={() => setGlobalMoving(true)}
      onAnimationComplete={() => {
        setGlobalMoving(false)
        // The push entrance is done: join document flow (window is at 0).
        if (isTop && moving && !returning && x.get() === 0) setMoving(false)
      }}
    >
      <ViewStateContext.Provider value={!moving}>
        <ResumeContext.Provider value={subscribeResume}>
          <div ref={innerRef}>{children}</div>
        </ResumeContext.Provider>
      </ViewStateContext.Provider>
      {isUnder && <motion.div style={{ opacity: dim }} className="absolute inset-0 bg-black" />}
    </motion.div>
  )
}
