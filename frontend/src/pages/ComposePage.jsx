import { useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import Composer from './Composer'
import PageShell from '../components/PageShell'
import PageHeader from '../components/PageHeader'
import { PostCardSkeleton } from '../components/Skeleton'
import { useAsyncEffect } from '../lib/useAsyncEffect'
import { readCache, writeCache } from '../lib/resourceCache'

// Set when the composer posts at least one climb, read and cleared by the
// feed when it comes back to the top (it decides whether to offer the
// feedback prompt).
export const POSTED_FLAG = 'composer:posted'

// The composer as a page in the view stack (/compose to create,
// /posts/:id/edit to edit) rather than a modal. A full page scrolls the
// window like every other screen, which is what finally removes the iOS
// "stuck at the bottom of the sheet" scroll lock, and it slides in and out
// like any other push. The pages beneath refresh themselves when they come
// back to the top (useOnResume), so nothing has to be threaded back here.
export default function ComposePage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [post, setPost] = useState(() => (id ? readCache(`post:${id}`) ?? null : null))
  const [loading, setLoading] = useState(Boolean(id) && !post)

  useAsyncEffect(async () => {
    if (!id || post) return
    const { ok, data } = await api.getPost(id)
    setLoading(false)
    if (ok) setPost(writeCache(`post:${id}`, data))
    else navigate(-1)
  }, [id])

  // Opened from a cold deep link there is nothing to go back to.
  const close = () => {
    if (location.key === 'default') navigate('/', { replace: true })
    else navigate(-1)
  }

  if (loading) {
    return (
      <PageShell header={<PageHeader title="Edit post" />}>
        <main className="max-w-2xl mx-auto px-4 py-6">
          <PostCardSkeleton />
        </main>
      </PageShell>
    )
  }

  return (
    <Composer
      key={id ?? 'new'}
      post={post ?? undefined}
      onClose={close}
      onPosted={() => writeCache(POSTED_FLAG, true)}
      onUpdated={(updated) => writeCache(`post:${updated.id}`, updated)}
    />
  )
}
