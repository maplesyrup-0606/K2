import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import Button from '../components/Button'
import FormField from '../components/FormField'
import { SUPPORT_EMAIL } from '../lib/legal'
import { isNative, platform } from '../lib/native'
import { setAuthToken } from '../lib/authToken'
import { nativeSignIn, nativeProviderAvailable } from '../lib/nativeAuth'

function LegalLinks() {
  return (
    <>
      <Link to="/terms" className="underline hover:text-stone-700 dark:hover:text-stone-200">Terms</Link>
      {' and '}
      <Link to="/privacy" className="underline hover:text-stone-700 dark:hover:text-stone-200">Privacy Policy</Link>
    </>
  )
}

const OAUTH_BUTTON_CLASS =
  'flex items-center justify-center gap-3 bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 rounded-lg px-6 py-3 font-medium hover:bg-stone-700 dark:hover:bg-stone-300 transition disabled:opacity-50'

// A link on the web (the server runs the OAuth redirect); a button in the
// native shells, where the device SDK signs in and `onClick` does the rest.
const OAuthButton = ({ href, onClick, disabled, children }) =>
  onClick ? (
    <button type="button" onClick={onClick} disabled={disabled} className={OAUTH_BUTTON_CLASS}>
      {children}
    </button>
  ) : (
    <a href={href} className={OAUTH_BUTTON_CLASS}>
      {children}
    </a>
  )

// The backend's OAuth callbacks redirect here with ?error=<reason> when a
// provider round-trip fails (user cancelled, no email on the account) instead
// of showing a server error page mid-login.
const OAUTH_ERROR_MESSAGES = {
  oauth_cancelled: 'Sign-in was cancelled. Try again when you’re ready.',
  oauth_no_email: 'That account didn’t share an email address, which K2 needs.',
  oauth_state: 'Sign-in didn’t complete — please try again.',
  oauth_failed: 'Sign-in failed on the provider’s side. Try again in a moment.',
  account_suspended: 'This account has been suspended. Email k2bouldering@gmail.com if you think that’s a mistake.',
}

// Neutral confirmations the app lands here with (?notice=<key>), e.g. after
// the user deletes their account from the profile page.
const NOTICE_MESSAGES = {
  account_deleted: 'Your account and everything in it have been deleted.',
}

function messageFromUrl(param, messages) {
  const key = new URLSearchParams(window.location.search).get(param)
  // hasOwn, not a bare lookup: ?error=__proto__ would otherwise resolve to
  // Object.prototype, and rendering an object as a React child crashes the page.
  return key && Object.hasOwn(messages, key) ? messages[key] : ''
}

const initialErrorFromUrl = () => messageFromUrl('error', OAUTH_ERROR_MESSAGES)
const initialNoticeFromUrl = () => messageFromUrl('notice', NOTICE_MESSAGES)

export default function Login() {
  // 'login' | 'signup' | 'forgot-password' | 'pending-verification' | 'reset-sent'
  const [mode, setMode] = useState('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [acceptTerms, setAcceptTerms] = useState(false)
  const [error, setError] = useState(initialErrorFromUrl)
  const [notice] = useState(initialNoticeFromUrl)
  const [submitting, setSubmitting] = useState(false)

  const resetFormError = () => setError('')

  const handleLogin = async (e) => {
    e.preventDefault()
    resetFormError()
    setSubmitting(true)
    // The native shells can't use the session cookie across origins, so they
    // ask for a bearer token and keep it on the device (lib/authToken).
    const { ok, status, data } = await api.login(
      email, password, isNative ? { issueToken: true, client: platform } : {},
    )
    setSubmitting(false)
    if (ok) {
      if (data?.token) setAuthToken(data.token)
      // No AuthContext — App.jsx re-fetches /api/auth/me on mount, so a full
      // navigation is how the rest of the SPA learns about the new session
      // (mirrors how the Google OAuth redirect flow already works).
      window.location.assign('/')
      return
    }
    if (status === 403 && data?.code === 'unverified') {
      setMode('pending-verification')
      return
    }
    setError(data?.error || 'Invalid email or password')
  }

  const handleSignup = async (e) => {
    e.preventDefault()
    resetFormError()
    if (password !== confirmPassword) {
      setError('Passwords don’t match')
      return
    }
    if (!acceptTerms) {
      setError('Please accept the Terms and Privacy Policy to continue.')
      return
    }
    setSubmitting(true)
    const { ok, data } = await api.signup(email, password, displayName, acceptTerms)
    setSubmitting(false)
    if (ok) {
      setMode('pending-verification')
      return
    }
    setError(data?.error || 'Could not create account')
  }

  // Native shells only: the device SDK signs in, lib/nativeAuth stores the
  // bearer token, and a full reload lets App.jsx pick up the session.
  const handleNativeSignIn = async (provider) => {
    resetFormError()
    setSubmitting(true)
    const result = await nativeSignIn(provider)
    setSubmitting(false)
    if (result.ok) {
      window.location.assign('/')
      return
    }
    if (!result.cancelled) setError(result.error)
  }

  const handleForgotPassword = async (e) => {
    e.preventDefault()
    resetFormError()
    setSubmitting(true)
    await api.forgotPassword(email)
    setSubmitting(false)
    setMode('reset-sent')
  }

  const handleResend = async () => {
    await api.resendVerification(email)
  }

  if (mode === 'pending-verification') {
    return (
      <div className="min-h-screen bg-stone-50 dark:bg-stone-950 flex flex-col items-center justify-center p-6 text-center">
        <h1 className="text-4xl font-bold tracking-tight text-stone-900 dark:text-stone-100">Check your email</h1>
        <p className="mt-3 text-stone-500 dark:text-stone-400 max-w-xs">
          We sent a verification link to <span className="font-medium">{email}</span>. Click it to finish setting up your account. The link expires in 3 days.
        </p>
        <p className="mt-3 text-xs text-stone-400 dark:text-stone-500 max-w-xs">
          Don't see it? Check your spam or junk folder.
        </p>
        <button
          onClick={handleResend}
          className="mt-6 text-sm text-violet-600 dark:text-violet-400 hover:underline"
        >
          Resend email
        </button>
        <button
          onClick={() => { setMode('login'); resetFormError() }}
          className="mt-8 text-xs text-stone-400 dark:text-stone-500 hover:underline"
        >
          Back to sign in
        </button>
      </div>
    )
  }

  if (mode === 'reset-sent') {
    return (
      <div className="min-h-screen bg-stone-50 dark:bg-stone-950 flex flex-col items-center justify-center p-6 text-center">
        <h1 className="text-4xl font-bold tracking-tight text-stone-900 dark:text-stone-100">Check your email</h1>
        <p className="mt-3 text-stone-500 dark:text-stone-400 max-w-xs">
          If an account exists for <span className="font-medium">{email}</span>, we sent a link to reset your password. The link expires in 1 hour.
        </p>
        <p className="mt-3 text-xs text-stone-400 dark:text-stone-500 max-w-xs">
          Don't see it? Check your spam or junk folder.
        </p>
        <button
          onClick={() => { setMode('login'); resetFormError() }}
          className="mt-8 text-xs text-stone-400 dark:text-stone-500 hover:underline"
        >
          Back to sign in
        </button>
      </div>
    )
  }

  if (mode === 'forgot-password') {
    return (
      <div className="min-h-screen bg-stone-50 dark:bg-stone-950 flex flex-col items-center justify-center p-6">
        <h1 className="text-4xl font-bold tracking-tight text-stone-900 dark:text-stone-100">Reset password</h1>
        <form onSubmit={handleForgotPassword} className="mt-8 w-full max-w-xs flex flex-col gap-4">
          <FormField
            label="Email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Sending…' : 'Send reset link'}
          </Button>
        </form>
        <button
          onClick={() => { setMode('login'); resetFormError() }}
          className="mt-6 text-xs text-stone-400 dark:text-stone-500 hover:underline"
        >
          Back to sign in
        </button>
      </div>
    )
  }

  const isSignup = mode === 'signup'

  return (
    <div className="min-h-screen bg-stone-50 dark:bg-stone-950 flex flex-col items-center justify-center p-6">
      <h1 className="text-6xl font-bold tracking-tight text-stone-900 dark:text-stone-100">K2</h1>
      <p className="mt-3 text-stone-500 dark:text-stone-400">Climbing log for friends</p>

      <div className="mt-10 w-full max-w-xs flex flex-col gap-3">
        {isNative ? (
          <>
            {/* Only providers this build is configured for (see lib/nativeAuth).
                Apple requires Sign in with Apple wherever Google is offered on iOS. */}
            {nativeProviderAvailable('google') && (
              <OAuthButton onClick={() => handleNativeSignIn('google')} disabled={submitting}>Sign in with Google</OAuthButton>
            )}
            {nativeProviderAvailable('apple') && (
              <OAuthButton onClick={() => handleNativeSignIn('apple')} disabled={submitting}>Sign in with Apple</OAuthButton>
            )}
          </>
        ) : (
          <>
            <OAuthButton href={api.loginUrl}>Sign in with Google</OAuthButton>
            {api.appleEnabled && <OAuthButton href={api.appleLoginUrl}>Sign in with Apple</OAuthButton>}
          </>
        )}
        <p className="text-[11px] leading-snug text-center text-stone-400 dark:text-stone-500">
          By continuing with Google or Apple you agree to K2’s <LegalLinks />.
        </p>
      </div>

      <div className="mt-6 w-full max-w-xs flex items-center gap-3 text-xs text-stone-400 dark:text-stone-500">
        <div className="flex-1 h-px bg-stone-200 dark:bg-stone-800" />
        or
        <div className="flex-1 h-px bg-stone-200 dark:bg-stone-800" />
      </div>

      <form
        onSubmit={isSignup ? handleSignup : handleLogin}
        className="mt-6 w-full max-w-xs flex flex-col gap-4"
      >
        {isSignup && (
          <FormField
            label="Name"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        )}
        <FormField
          label="Email"
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <FormField
          label="Password"
          type="password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {isSignup && (
          <FormField
            label="Confirm password"
            type="password"
            required
            minLength={8}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
        )}
        {isSignup && (
          <label className="flex items-start gap-2.5 text-xs text-stone-500 dark:text-stone-400 leading-snug">
            <input
              type="checkbox"
              checked={acceptTerms}
              onChange={(e) => setAcceptTerms(e.target.checked)}
              className="mt-0.5 accent-violet-600"
            />
            <span>
              I’m at least 13 and I agree to K2’s <LegalLinks />.
            </span>
          </label>
        )}
        {!isSignup && (
          <button
            type="button"
            onClick={() => { setMode('forgot-password'); resetFormError() }}
            className="self-end -mt-2 text-xs text-stone-400 dark:text-stone-500 hover:underline"
          >
            Forgot password?
          </button>
        )}
        {notice && !error && <p className="text-sm text-stone-600 dark:text-stone-400">{notice}</p>}
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <Button type="submit" disabled={submitting}>
          {submitting ? 'Please wait…' : isSignup ? 'Create account' : 'Sign in'}
        </Button>
      </form>

      <button
        onClick={() => { setMode(isSignup ? 'login' : 'signup'); resetFormError() }}
        className="mt-6 text-xs text-stone-400 dark:text-stone-500 hover:underline"
      >
        {isSignup ? 'Already have an account? Sign in' : "Don't have an account? Sign up"}
      </button>

      <p className="mt-8 text-[11px] text-stone-400 dark:text-stone-600 flex gap-3">
        <Link to="/terms" className="hover:underline">Terms</Link>
        <Link to="/privacy" className="hover:underline">Privacy</Link>
        <a href={`mailto:${SUPPORT_EMAIL}`} className="hover:underline">Support</a>
      </p>
    </div>
  )
}
