import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { api } from '../api'
import PageShell from '../components/PageShell'
import PageHeader from '../components/PageHeader'
import FormField from '../components/FormField'
import Button from '../components/Button'

const CATEGORIES = [
  ['bug', 'Bug'],
  ['idea', 'Idea'],
  ['confusing', 'Confusing'],
  ['other', 'Other'],
]
const MAX_MESSAGE_LENGTH = 2000
const MAX_PHOTOS = 3
// The server rejects requests over 10MB, so stop short of it here and say why
// instead of letting the upload fail with an opaque error.
const MAX_TOTAL_PHOTO_BYTES = 9 * 1024 * 1024
// Proxy-level 413/429 responses aren't JSON, so there is no server message.
const STATUS_ERRORS = {
  413: 'Those photos are too large — try fewer or smaller ones.',
  429: "You've sent a lot of feedback lately — please try again later.",
}

export default function Feedback() {
  const location = useLocation()
  // The page the user came from, so a "this is broken" report says where.
  const from = location.state?.from
  const [category, setCategory] = useState('idea')
  const [message, setMessage] = useState('')
  // Each entry owns its preview object URL, created when the photo is picked
  // and revoked exactly when it is removed (or the page unmounts).
  const [photos, setPhotos] = useState([])
  const photosRef = useRef(photos)
  const [submitting, setSubmitting] = useState(false)
  // State alone can't stop two submit events fired before the next render.
  const submittingRef = useRef(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState(null)
  const thanksRef = useRef(null)

  useEffect(() => {
    photosRef.current = photos
  }, [photos])

  useEffect(() => () => photosRef.current.forEach(({ url }) => URL.revokeObjectURL(url)), [])

  // The form (and the focused submit button) unmounts on success, so move
  // focus to the confirmation or keyboard/screen-reader users are stranded.
  useEffect(() => {
    if (sent) thanksRef.current?.focus()
  }, [sent])

  function handlePhotosChange(event) {
    const picked = Array.from(event.target.files)
    event.target.value = ''
    const room = MAX_PHOTOS - photos.length
    const accepted = picked.slice(0, room)
    const totalBytes = [...photos.map(({ file }) => file), ...accepted].reduce(
      (sum, file) => sum + file.size,
      0
    )
    if (totalBytes > MAX_TOTAL_PHOTO_BYTES) {
      setError('Those photos are too large together — try fewer or smaller ones.')
      return
    }
    setError(picked.length > room ? `Only ${MAX_PHOTOS} photos allowed — extras were skipped.` : null)
    setPhotos((current) => [
      ...current,
      ...accepted.map((file) => ({ file, url: URL.createObjectURL(file) })),
    ])
  }

  function removePhoto(index) {
    URL.revokeObjectURL(photos[index].url)
    setPhotos((current) => current.filter((_, photoIndex) => photoIndex !== index))
    setError(null)
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (submittingRef.current || !message.trim()) return
    submittingRef.current = true
    setSubmitting(true)
    setError(null)
    try {
      const { ok, status, data } = await api.sendFeedback({
        category,
        message,
        page: from,
        photos: photos.map(({ file }) => file),
      })
      if (!ok) {
        setError(data?.error || STATUS_ERRORS[status] || 'Failed to send feedback')
        return
      }
      setSent(true)
    } catch {
      // fetch rejects on offline / dropped connection — common in a gym.
      setError("Couldn't reach the server. Check your connection and try again.")
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  function sendAnother() {
    photos.forEach(({ url }) => URL.revokeObjectURL(url))
    setPhotos([])
    setMessage('')
    setSent(false)
  }

  return (
    <PageShell header={<PageHeader title="Feedback" />}>
      <main className="max-w-2xl mx-auto px-4 py-6 pb-24 sm:pb-6">
        {sent ? (
          <div
            role="status"
            className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-8 text-center"
          >
            <h2
              ref={thanksRef}
              tabIndex={-1}
              className="text-xl font-semibold text-stone-900 dark:text-stone-100 focus:outline-none"
            >
              Thanks!
            </h2>
            <p className="mt-2 text-sm text-stone-500 dark:text-stone-400">
              Your feedback is in. We read all of it.
            </p>
            <button
              type="button"
              onClick={sendAnother}
              className="mt-4 py-2 px-3 text-sm text-violet-600 dark:text-violet-400 hover:underline"
            >
              Send more
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <p className="text-sm text-stone-500 dark:text-stone-400">
              Found a bug, have an idea, or something confusing? Tell us — it goes straight to the team.
            </p>

            <div role="radiogroup" aria-label="Type of feedback" className="flex flex-wrap gap-2">
              {CATEGORIES.map(([key, label]) => (
                <label key={key} className="cursor-pointer">
                  <input
                    type="radio"
                    name="category"
                    value={key}
                    checked={category === key}
                    onChange={() => setCategory(key)}
                    className="sr-only peer"
                  />
                  <span className="inline-block px-4 py-2.5 rounded-full text-sm font-medium transition bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 peer-checked:bg-stone-900 peer-checked:text-white dark:peer-checked:bg-stone-100 dark:peer-checked:text-stone-900 peer-focus-visible:ring-2 peer-focus-visible:ring-violet-500">
                    {label}
                  </span>
                </label>
              ))}
            </div>

            <FormField
              textarea
              label="What's on your mind?"
              rows={6}
              maxLength={MAX_MESSAGE_LENGTH}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              inputClassName="resize-none"
            />

            <div>
              <div className="flex flex-wrap gap-2">
                {photos.map(({ url }, index) => (
                  <div key={url} className="relative w-20 h-20 rounded-xl overflow-hidden border border-stone-200 dark:border-stone-700">
                    <img src={url} alt="" className="w-full h-full object-cover" />
                    <button
                      type="button"
                      onClick={() => removePhoto(index)}
                      aria-label={`Remove photo ${index + 1}`}
                      className="absolute top-0 right-0 w-10 h-10 flex items-start justify-end p-1"
                    >
                      <span className="w-6 h-6 rounded-full bg-black/60 text-white text-xs flex items-center justify-center">
                        ✕
                      </span>
                    </button>
                  </div>
                ))}
                {photos.length < MAX_PHOTOS && (
                  <label className="w-20 h-20 rounded-xl border border-dashed border-stone-300 dark:border-stone-600 flex flex-col items-center justify-center gap-1 text-xs text-stone-500 dark:text-stone-400 cursor-pointer hover:bg-stone-100 dark:hover:bg-stone-800 transition focus-within:ring-2 focus-within:ring-violet-500">
                    <span className="text-lg leading-none" aria-hidden="true">+</span>
                    Photo
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      onChange={handlePhotosChange}
                      className="sr-only"
                    />
                  </label>
                )}
              </div>
              <div className="text-xs text-stone-400 dark:text-stone-500 mt-1">
                Optional — up to {MAX_PHOTOS} screenshots.
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 rounded-2xl p-3 text-sm"
              >
                {error}
              </div>
            )}

            <Button type="submit" disabled={submitting || !message.trim()} className="w-full">
              {submitting ? 'Sending…' : 'Send feedback'}
            </Button>
          </form>
        )}
      </main>
    </PageShell>
  )
}
