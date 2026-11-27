import { useState } from 'react'
import { api } from '../api'
import Modal from './Modal'

// Mirrors models.REPORT_REASONS on the backend.
const REASONS = [
  ['spam', 'Spam or misleading'],
  ['harassment', 'Harassment or bullying'],
  ['inappropriate', 'Inappropriate content'],
  ['other', 'Something else'],
]

// Bottom sheet for flagging a post, comment or account to the admins.
// `target` is { type: 'post' | 'comment' | 'user', id, label } where label
// names what's being reported in the heading ("this post", "@bob", ...).
export default function ReportSheet({ target, onClose }) {
  const [reason, setReason] = useState(null)
  const [details, setDetails] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [done, setDone] = useState(false)

  async function submit(event) {
    event.preventDefault()
    if (!reason || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await api.reportContent({
        targetType: target.type,
        targetId: target.id,
        reason,
        details: details.trim(),
      })
      if (!res.ok) {
        setError(res.data?.error || 'Could not send the report. Try again.')
        return
      }
      setDone(true)
    } catch {
      setError('Could not reach K2. Check your connection and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  if (done) {
    return (
      <Modal as="div" role="dialog" aria-labelledby="report-done-title">
        <h2 id="report-done-title" className="text-base font-semibold text-stone-900 dark:text-stone-100">Thanks for letting us know</h2>
        <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
          An admin will take a look. If you’d rather not see this person at all, you can block them from their profile.
        </p>
        <button
          type="button"
          onClick={onClose}
          className="mt-5 w-full py-2.5 rounded-xl text-sm font-medium bg-violet-600 text-white hover:bg-violet-700 transition"
        >
          Done
        </button>
      </Modal>
    )
  }

  return (
    <Modal as="form" onSubmit={submit} role="dialog" aria-labelledby="report-title">
      <h2 id="report-title" className="text-base font-semibold text-stone-900 dark:text-stone-100">
        Report {target.label}
      </h2>
      <fieldset className="mt-4 space-y-1">
        <legend className="sr-only">Reason</legend>
        {REASONS.map(([value, label]) => (
          <label
            key={value}
            className={`flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer text-sm transition ${
              reason === value
                ? 'bg-violet-50 dark:bg-violet-900/30 text-violet-800 dark:text-violet-200'
                : 'text-stone-700 dark:text-stone-300 hover:bg-stone-50 dark:hover:bg-stone-800/50'
            }`}
          >
            <input
              type="radio"
              name="reason"
              value={value}
              checked={reason === value}
              onChange={() => setReason(value)}
              className="accent-violet-600"
            />
            {label}
          </label>
        ))}
      </fieldset>
      <label className="block mt-3">
        <span className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1">Anything else? (optional)</span>
        <textarea
          value={details}
          onChange={(event) => setDetails(event.target.value.slice(0, 500))}
          rows={3}
          className="w-full rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-800 px-3 py-2 text-sm text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
        />
      </label>
      {error && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      <div className="mt-4 flex gap-3">
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 disabled:opacity-50 transition"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!reason || submitting}
          className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition"
        >
          {submitting ? 'Sending…' : 'Send report'}
        </button>
      </div>
    </Modal>
  )
}
