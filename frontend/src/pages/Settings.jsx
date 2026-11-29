import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api'
import PageShell from '../components/PageShell'
import PageHeader from '../components/PageHeader'
import FormField from '../components/FormField'
import PushToggle from '../components/PushToggle'
import { SUPPORT_EMAIL } from '../lib/legal'
import { getStoredTheme, setStoredTheme } from '../theme'

const THEME_OPTIONS = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
]
const APP_VERSION = import.meta.env.VITE_APP_VERSION || 'web'

// iOS-style grouped list. Rows are links, buttons, or plain content.
function Group({ title, children }) {
  return (
    <section className="space-y-2">
      {title && (
        <h2 className="px-4 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h2>
      )}
      <div className="rounded-2xl bg-white dark:bg-stone-900 divide-y divide-stone-100 dark:divide-stone-800 shadow-sm">
        {children}
      </div>
    </section>
  )
}

const rowBase = 'w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left text-sm'
const rowClass = `${rowBase} text-stone-800 dark:text-stone-200`
const Chevron = () => <span aria-hidden="true" className="text-stone-400 dark:text-stone-500">›</span>

function LinkRow({ to, state, children, detail }) {
  return (
    <Link to={to} state={state} className={rowClass}>
      <span>{children}</span>
      <span className="flex items-center gap-2 text-stone-400 dark:text-stone-500">
        {detail && <span className="text-xs">{detail}</span>}
        <Chevron />
      </span>
    </Link>
  )
}

export default function Settings({ currentUser, onLogout }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [theme, setTheme] = useState(() => getStoredTheme() ?? 'system')

  function chooseTheme(value) {
    setStoredTheme(value === 'system' ? null : value)
    setTheme(value)
  }

  async function logout() {
    await api.logout()
    if (onLogout) await onLogout()
    navigate('/login')
  }

  // Account deletion asks for the username so the irreversible call can't
  // happen on a stray tap.
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState('')
  const [deleteError, setDeleteError] = useState(null)
  const [deleting, setDeleting] = useState(false)

  function openDeleteSheet() {
    setDeleteConfirm('')
    setDeleteError(null)
    setDeleteOpen(true)
  }

  async function deleteAccount() {
    setDeleting(true)
    setDeleteError(null)
    try {
      const res = await api.deleteAccount(deleteConfirm.trim())
      if (!res.ok) {
        setDeleteError(res.data?.error || 'Could not delete your account. Try again.')
        return
      }
      if (onLogout) await onLogout()
      navigate('/login?notice=account_deleted', { replace: true })
    } catch {
      setDeleteError('Could not reach K2. Check your connection and try again.')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <PageShell header={<PageHeader title="Settings" backTo={`/u/${currentUser.username}`} />}>
      <main className="max-w-2xl mx-auto px-4 py-6 pb-24 sm:pb-6 space-y-6">
        <Group title="Account">
          <div className={rowClass}>
            <span>Signed in as</span>
            <span className="text-stone-500 dark:text-stone-400">@{currentUser.username}</span>
          </div>
          <button type="button" onClick={logout} className={rowClass}>
            <span>Log out</span>
            <Chevron />
          </button>
          <button type="button" onClick={openDeleteSheet} className={`${rowBase} text-red-600 dark:text-red-400`}>
            <span>Delete account</span>
            <Chevron />
          </button>
        </Group>

        <Group title="Appearance">
          <div className="px-4 py-3.5 space-y-2">
            <span className="text-sm text-stone-800 dark:text-stone-200">Theme</span>
            <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-1 rounded-xl bg-stone-100 dark:bg-stone-800 p-1">
              {THEME_OPTIONS.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={theme === value}
                  onClick={() => chooseTheme(value)}
                  className={`py-1.5 rounded-lg text-sm font-medium transition-colors ${
                    theme === value
                      ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-stone-100 shadow-sm'
                      : 'text-stone-500 dark:text-stone-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-xs text-stone-400 dark:text-stone-500">System follows your device setting, so the launch screen and the app always match.</p>
          </div>
        </Group>

        <Group title="Notifications">
          <div className="px-4 py-3.5">
            <PushToggle />
          </div>
        </Group>

        <Group title="Privacy & safety">
          <LinkRow to="/settings/blocked">Blocked users</LinkRow>
        </Group>

        <Group title="Help & feedback">
          <LinkRow to="/feedback" state={{ from: location.pathname }}>Send feedback</LinkRow>
          <a href={`mailto:${SUPPORT_EMAIL}`} className={rowClass}>
            <span>Contact support</span>
            <span className="text-xs text-stone-400 dark:text-stone-500">{SUPPORT_EMAIL}</span>
          </a>
        </Group>

        <Group title="About">
          <LinkRow to="/terms">Terms of Service</LinkRow>
          <LinkRow to="/privacy">Privacy Policy</LinkRow>
          <div className={rowClass}>
            <span>Version</span>
            <span className="text-stone-500 dark:text-stone-400 tabular-nums">{APP_VERSION}</span>
          </div>
        </Group>

        {currentUser.is_admin && (
          <Group title="Admin">
            <LinkRow to="/admin/reports">Reports</LinkRow>
            <LinkRow to="/admin/invites">Invites</LinkRow>
          </Group>
        )}
      </main>

      {deleteOpen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end sm:justify-center sm:items-center">
          <div className="absolute inset-0 bg-black/40" onClick={() => !deleting && setDeleteOpen(false)} />
          <form
            onSubmit={(event) => {
              event.preventDefault()
              deleteAccount()
            }}
            className="relative bg-white dark:bg-stone-900 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-md p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-6 space-y-4 shadow-xl"
          >
            <h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">Delete your account?</h2>
            <p className="text-sm text-stone-600 dark:text-stone-400">
              This permanently removes your profile, every climb and photo you’ve posted, your comments,
              reactions, plans and followers. It cannot be undone.
            </p>
            <FormField
              label={`Type ${currentUser.username} to confirm`}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={deleteConfirm}
              onChange={(event) => setDeleteConfirm(event.target.value)}
              disabled={deleting}
            />
            {deleteError && <p className="text-sm text-red-600 dark:text-red-400">{deleteError}</p>}
            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => setDeleteOpen(false)}
                disabled={deleting}
                className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 disabled:opacity-50 transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deleting || deleteConfirm.trim().toLowerCase() !== currentUser.username}
                className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition"
              >
                {deleting ? 'Deleting…' : 'Delete account'}
              </button>
            </div>
          </form>
        </div>
      )}
    </PageShell>
  )
}
