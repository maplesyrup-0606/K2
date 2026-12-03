import { useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { api, mediaUrl } from '../api'
import { useAsyncEffect } from '../lib/useAsyncEffect'
import PageShell from '../components/PageShell'
import PageHeader from '../components/PageHeader'

const REASON_LABELS = {
  spam: 'Spam',
  harassment: 'Harassment',
  inappropriate: 'Inappropriate',
  other: 'Other',
}

const ACTION_LABELS = {
  dismissed: 'Dismissed',
  removed: 'Content removed',
  banned: 'User banned',
}

function when(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function UserChip({ user }) {
  if (!user) return <span className="text-stone-400 dark:text-stone-500">deleted user</span>
  return (
    <Link to={`/u/${user.username}`} className="font-medium text-stone-900 dark:text-stone-100 hover:underline">
      {user.display_name}
      <span className="text-stone-400 dark:text-stone-500 font-normal"> @{user.username}</span>
      {user.is_banned && (
        <span className="ml-1.5 text-[10px] uppercase tracking-wide font-semibold text-red-600 dark:text-red-400">banned</span>
      )}
    </Link>
  )
}

function ReportedContent({ report }) {
  if (report.post) {
    return (
      <Link to={`/posts/${report.post.id}`} className="mt-3 flex gap-3 items-start">
        <img
          src={mediaUrl(report.post.photo_path)}
          alt=""
          className="w-16 h-16 rounded-lg object-cover bg-stone-200 dark:bg-stone-800 shrink-0"
        />
        <span className="text-sm text-stone-600 dark:text-stone-400 line-clamp-3">
          {report.post.notes || <em>No notes on this climb.</em>}
        </span>
      </Link>
    )
  }
  if (report.comment) {
    return (
      <Link
        to={`/posts/${report.comment.post_id}`}
        className="mt-3 block text-sm text-stone-700 dark:text-stone-300 bg-stone-50 dark:bg-stone-800/50 rounded-lg px-3 py-2 whitespace-pre-wrap"
      >
        “{report.comment.body}”
      </Link>
    )
  }
  if (report.target_type === 'user') return null
  return <p className="mt-3 text-sm italic text-stone-400 dark:text-stone-500">This content has since been deleted.</p>
}

export default function AdminReports({ currentUser }) {
  const [status, setStatus] = useState('open')
  const [reports, setReports] = useState([])
  const [openCount, setOpenCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [busyId, setBusyId] = useState(null)

  const reload = useAsyncEffect(async () => {
    setLoading(true)
    setError(null)
    const { ok, data } = await api.listReports(status)
    setLoading(false)
    if (!ok) {
      setError(data?.error || 'Could not load reports')
      return
    }
    setReports(data.reports)
    setOpenCount(data.open_count)
  }, [status])

  if (!currentUser?.is_admin) return <Navigate to="/" replace />

  async function resolve(report, action) {
    const prompts = {
      remove: 'Delete this content? Every open report on it will be closed.',
      ban: `Suspend @${report.reported_user?.username}? They will be signed out everywhere and hidden from everyone. The reported content (if any) is deleted too.`,
    }
    if (prompts[action] && !window.confirm(prompts[action])) return
    setBusyId(report.id)
    setError(null)
    const { ok, data } = await api.resolveReport(report.id, action)
    setBusyId(null)
    if (!ok) {
      setError(data?.error || 'Could not resolve the report')
      return
    }
    reload()
  }

  async function unban(user) {
    if (!window.confirm(`Lift the suspension on @${user.username}?`)) return
    setBusyId(`unban-${user.id}`)
    const { ok, data } = await api.unbanUser(user.id)
    setBusyId(null)
    if (!ok) {
      setError(data?.error || 'Could not lift the suspension')
      return
    }
    reload()
  }

  return (
    <PageShell header={<PageHeader title="Reports" backTo="/admin/invites" />}>
      <main className="max-w-2xl mx-auto px-4 py-6 pb-24 sm:pb-6">
        <div role="tablist" aria-label="Report status" className="flex border-b border-stone-200 dark:border-stone-800">
          {[['open', `Open${openCount ? ` (${openCount})` : ''}`], ['closed', 'Closed']].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={status === key}
              onClick={() => setStatus(key)}
              className={`-mb-px flex-1 border-b-2 py-3 text-sm font-medium transition ${
                status === key
                  ? 'border-violet-600 text-violet-700 dark:text-violet-300'
                  : 'border-transparent text-stone-500 dark:text-stone-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {error && <p className="mt-4 text-sm text-red-600 dark:text-red-400">{error}</p>}

        {loading ? (
          <div className="text-center text-stone-400 dark:text-stone-500 py-12">Loading…</div>
        ) : reports.length === 0 ? (
          <div className="text-center text-stone-400 dark:text-stone-500 py-12">
            {status === 'open' ? 'Nothing to review. 🎉' : 'No closed reports yet.'}
          </div>
        ) : (
          <ul className="mt-4 space-y-3">
            {reports.map((report) => {
              const busy = busyId === report.id
              return (
                <li
                  key={report.id}
                  className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-sm text-stone-700 dark:text-stone-300">
                      <span className="inline-block text-[10px] uppercase tracking-wide font-semibold px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-400 mr-2">
                        {report.target_type}
                      </span>
                      <span className="font-medium">{REASON_LABELS[report.reason] || report.reason}</span>
                    </div>
                    <span className="text-xs text-stone-400 dark:text-stone-500 whitespace-nowrap">{when(report.created_at)}</span>
                  </div>

                  <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
                    <UserChip user={report.reporter} /> reported <UserChip user={report.reported_user} />
                  </p>
                  {report.details && (
                    <p className="mt-2 text-sm text-stone-700 dark:text-stone-300 whitespace-pre-wrap">{report.details}</p>
                  )}
                  <ReportedContent report={report} />

                  {report.status === 'open' ? (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => resolve(report, 'dismiss')}
                        className="text-sm font-medium px-3 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 disabled:opacity-50 transition"
                      >
                        Dismiss
                      </button>
                      {(report.post || report.comment) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => resolve(report, 'remove')}
                          className="text-sm font-medium px-3 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 hover:bg-amber-200 dark:hover:bg-amber-900/60 disabled:opacity-50 transition"
                        >
                          Remove content
                        </button>
                      )}
                      {report.reported_user && !report.reported_user.is_banned && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => resolve(report, 'ban')}
                          className="text-sm font-medium px-3 py-1.5 rounded-xl bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition"
                        >
                          Ban user
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="mt-3 flex items-center justify-between gap-3 text-xs text-stone-500 dark:text-stone-400">
                      <span>
                        {ACTION_LABELS[report.action] || report.action}
                        {report.resolved_by && ` by @${report.resolved_by.username}`}
                        {report.resolved_at && ` · ${when(report.resolved_at)}`}
                      </span>
                      {report.reported_user?.is_banned && (
                        <button
                          type="button"
                          disabled={busyId === `unban-${report.reported_user.id}`}
                          onClick={() => unban(report.reported_user)}
                          className="font-medium text-violet-600 dark:text-violet-400 hover:underline disabled:opacity-50"
                        >
                          Lift suspension
                        </button>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </main>
    </PageShell>
  )
}
