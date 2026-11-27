// Which screens are "roots" (tab destinations) as opposed to pages pushed on
// top of them. Roots don't get the slide-in/slide-out treatment or the edge
// swipe-back; the Android back button leaves the app from one.
export function isRootPath(pathname, username) {
  if (pathname === '/' || pathname === '/plans' || pathname === '/login') return true
  return Boolean(username) && pathname === `/u/${username}`
}
