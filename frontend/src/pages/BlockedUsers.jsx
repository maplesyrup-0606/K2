import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, mediaUrl } from '../api'
import PageShell from '../components/PageShell'
import PageHeader from '../components/PageHeader'
import { useAsyncEffect } from '../lib/useAsyncEffect'

// Everyone the signed-in user has blocked, with a way to undo it without
// having to find the person's profile again.
export default function BlockedUsers() {
  const [users, setUsers] = useState(null)
  const [busy, setBusy] = useState(null)

  useAsyncEffect(async () => {
    const { ok, data } = await api.listBlocked()
    setUsers(ok ? data.users : [])
  }, [])

  async function unblock(username) {
    setBusy(username)
    const { ok } = await api.unblockUser(username)
    if (ok) setUsers((current) => current.filter((user) => user.username !== username))
    setBusy(null)
  }

  return (
    <PageShell header={<PageHeader title="Blocked users" backTo="/settings" />}>
      <main className="max-w-2xl mx-auto px-4 py-6 pb-24 sm:pb-6">
        {users === null ? null : users.length === 0 ? (
          <p className="text-sm text-stone-500 dark:text-stone-400 text-center py-12">
            You haven’t blocked anyone. Blocked people can’t see your climbs or follow you.
          </p>
        ) : (
          <ul className="rounded-2xl bg-white dark:bg-stone-900 divide-y divide-stone-100 dark:divide-stone-800 shadow-sm">
            {users.map((user) => (
              <li key={user.id} className="flex items-center gap-3 px-4 py-3">
                <Link to={`/u/${user.username}`} className="flex items-center gap-3 min-w-0 flex-1">
                  {user.avatar_url ? (
                    <img src={mediaUrl(user.avatar_url)} alt="" className="h-9 w-9 rounded-full object-cover bg-stone-200 dark:bg-stone-800" />
                  ) : (
                    <span className="h-9 w-9 rounded-full bg-stone-200 dark:bg-stone-800" />
                  )}
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-stone-900 dark:text-stone-100 truncate">{user.display_name || user.username}</span>
                    <span className="block text-xs text-stone-500 dark:text-stone-400 truncate">@{user.username}</span>
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={() => unblock(user.username)}
                  disabled={busy === user.username}
                  className="text-sm font-medium px-3 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 disabled:opacity-50"
                >
                  Unblock
                </button>
              </li>
            ))}
          </ul>
        )}
      </main>
    </PageShell>
  )
}
