import { useEffect, useRef, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { api, UPDATE_REQUIRED_EVENT } from './api'
import { attachNativeShell } from './lib/native'
import { isRootPath } from './lib/navigation'
import ViewStack from './components/ViewStack'
import { Terms, Privacy, DeleteAccountInfo } from './pages/Legal'
import { SUPPORT_EMAIL } from './lib/legal'
import { useAsyncEffect } from './lib/useAsyncEffect'
import Login from './pages/Login'
import Onboarding from './pages/Onboarding'
import Home from './pages/Home'
import Profile from './pages/Profile'
import Settings from './pages/Settings'
import BlockedUsers from './pages/BlockedUsers'
import SessionPage from './pages/SessionPage'
import PostPage from './pages/PostPage'
import ComposePage from './pages/ComposePage'
import Plans from './pages/Plans'
import People from './pages/People'
import Notifications from './pages/Notifications'
import Feedback from './pages/Feedback'
import Admin from './pages/Admin'
import AdminReports from './pages/AdminReports'
import Install from './pages/Install'
import VerifyEmail from './pages/VerifyEmail'
import ResetPassword from './pages/ResetPassword'
import BottomNav from './components/BottomNav'
import EnableNotificationsPrompt from './components/EnableNotificationsPrompt'

// Lives inside the router so the native shell (deep links, Android back) can
// drive navigation. Renders nothing; a no-op on the web.
function NativeBridge({ username }) {
  const navigate = useNavigate()
  const location = useLocation()
  const locationRef = useRef(location)
  useEffect(() => {
    locationRef.current = location
  }, [location])
  useEffect(() => {
    let cleanup = () => {}
    let cancelled = false
    attachNativeShell({
      navigate,
      getLocation: () => locationRef.current,
      isRoot: (pathname) => isRootPath(pathname, username),
    }).then((detach) => {
      if (cancelled) detach()
      else cleanup = detach
    })
    return () => {
      cancelled = true
      cleanup()
    }
  }, [navigate, username])
  return null
}

export default function App() {
  // me === undefined: still loading
  // me === null: not logged in
  // me === <object>: logged in
  const [me, setMe] = useState(undefined)
  // Set when the server answers 426: this native build is older than the
  // API supports. Nothing else is usable until the app is updated.
  const [updateRequired, setUpdateRequired] = useState(false)
  useEffect(() => {
    const onUpdateRequired = () => setUpdateRequired(true)
    window.addEventListener(UPDATE_REQUIRED_EVENT, onUpdateRequired)
    return () => window.removeEventListener(UPDATE_REQUIRED_EVENT, onUpdateRequired)
  }, [])

  const refresh = useAsyncEffect(async () => {
    try {
      const { ok, data } = await api.getMe()
      let user = ok ? data : null
      // The server buckets new posts into local days using this zone, so
      // keep it in step with the device (covers travel and first login).
      const deviceTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
      if (user && deviceTimezone && user.timezone !== deviceTimezone) {
        api.updateMe({ timezone: deviceTimezone })
        user = { ...user, timezone: deviceTimezone }
      }
      setMe(user)
    } catch {
      setMe(null)
    }
  }, [])

  if (updateRequired) {
    return (
      <div className="min-h-screen bg-stone-50 dark:bg-stone-950 flex flex-col items-center justify-center p-6 text-center">
        <h1 className="text-3xl font-bold tracking-tight text-stone-900 dark:text-stone-100">Update K2</h1>
        <p className="mt-3 max-w-xs text-stone-500 dark:text-stone-400">
          This version of the app is too old to talk to K2. Please install the latest update from the App Store or Google Play.
        </p>
        <a href={`mailto:${SUPPORT_EMAIL}`} className="mt-6 text-sm text-violet-600 dark:text-violet-400 hover:underline">
          Need help? {SUPPORT_EMAIL}
        </a>
      </div>
    )
  }

  if (me === undefined) {
    return (
      <div className="min-h-screen bg-stone-50 dark:bg-stone-950 flex items-center justify-center text-stone-400 dark:text-stone-500">
        Loading…
      </div>
    )
  }

  return (
    <BrowserRouter>
      <NativeBridge username={me?.username} />
      <ViewStack username={me?.username} renderRoutes={(location) => (
      <Routes location={location}>
        <Route
          path="/login"
          element={me ? <Navigate to="/" replace /> : <Login />}
        />
        <Route
          path="/onboarding"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : me.is_onboarded ? (
              <Navigate to="/" replace />
            ) : (
              <Onboarding user={me} onComplete={refresh} />
            )
          }
        />
        <Route
          path="/"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <Home user={me} onLogout={refresh} />
            )
          }
        />
        <Route
          path="/u/:username"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <Profile currentUser={me} onCurrentUserChange={setMe} />
            )
          }
        />
        <Route
          path="/u/:username/sessions/:date"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <SessionPage currentUser={me} />
            )
          }
        />
        <Route
          path="/settings"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <Settings currentUser={me} onLogout={refresh} />
            )
          }
        />
        <Route
          path="/settings/blocked"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <BlockedUsers />
            )
          }
        />
        <Route
          path="/compose"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <ComposePage />
            )
          }
        />
        <Route
          path="/posts/:id/edit"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <ComposePage />
            )
          }
        />
        <Route
          path="/posts/:id"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <PostPage currentUser={me} />
            )
          }
        />
        <Route
          path="/people"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <People />
            )
          }
        />
        <Route
          path="/notifications"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <Notifications />
            )
          }
        />
        <Route
          path="/feedback"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <Feedback />
            )
          }
        />
        <Route
          path="/plans"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <Plans currentUser={me} />
            )
          }
        />
        <Route
          path="/admin/invites"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <Admin currentUser={me} />
            )
          }
        />
        <Route
          path="/admin/reports"
          element={
            !me ? (
              <Navigate to="/login" replace />
            ) : !me.is_onboarded ? (
              <Navigate to="/onboarding" replace />
            ) : (
              <AdminReports currentUser={me} />
            )
          }
        />
        <Route path="/install" element={<Install />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/account/delete" element={<DeleteAccountInfo />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      )} />

      {me && me.is_onboarded && <BottomNav currentUser={me} />}
      {me && me.is_onboarded && <EnableNotificationsPrompt />}
      {import.meta.env.DEV && (
        <div className="fixed top-0 inset-x-0 z-[9999] h-1.5 bg-amber-400 pointer-events-none" />
      )}
    </BrowserRouter>
  )
}
