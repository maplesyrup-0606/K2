import { useState } from 'react'
import { useParams, useNavigate, Navigate } from 'react-router-dom'
import { api } from '../api'
import PostCard from '../components/PostCard'
import CommentThread from '../components/CommentThread'
import Composer from './Composer'
import { useAsyncEffect } from '../lib/useAsyncEffect'
import { useOnResume } from '../lib/viewLifecycle'
import { readCache, writeCache } from '../lib/resourceCache'
import { PostCardSkeleton } from '../components/Skeleton'
import PageShell from '../components/PageShell'
import PageHeader from '../components/PageHeader'

export default function PostPage({ currentUser }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const [post, setPost] = useState(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [editing, setEditing] = useState(null)

  const reload = useAsyncEffect(async () => {
    const cacheKey = `post:${id}`
    const cached = readCache(cacheKey)
    if (cached) {
      setPost(cached)
      setLoading(false)
    } else {
      setLoading(true)
    }
    const { ok, data } = await api.getPost(id)
    setLoading(false)
    if (!ok) {
      if (!cached) setNotFound(true)
      return
    }
    setPost(writeCache(cacheKey, data))
  }, [id])
  useOnResume(reload)

  async function handleDelete(postId) {
    const { ok, data } = await api.deletePost(postId)
    if (!ok) {
      window.alert(data?.error || 'Failed to delete')
      return
    }
    // Post is gone — navigate to the feed
    navigate('/')
  }

  function handleEdit(p) {
    setEditing(p)
  }

  function handleUpdated(updatedPost) {
    setPost(updatedPost)
  }

  function handleCommentCountChange(delta) {
    setPost((prev) => (prev ? { ...prev, comment_count: prev.comment_count + delta } : prev))
  }

  if (notFound) return <Navigate to="/" replace />


  return (
    <PageShell
      header={
        <PageHeader title="Post" />
      }
    >
      <main className="max-w-2xl mx-auto px-4 py-6 pb-24 sm:pb-6">
        {loading ? (
          <PostCardSkeleton />
        ) : post ? (
          <>
            <PostCard
              post={post}
              currentUserId={currentUser?.id}
              onDelete={handleDelete}
              onEdit={handleEdit}
              onReactionChange={handleUpdated}
              showActions
            />
            <CommentThread
              postId={post.id}
              currentUserId={currentUser?.id}
              onCommentCountChange={handleCommentCountChange}
            />
          </>
        ) : null}
      </main>

      {editing && (
        <Composer
          post={editing}
          onClose={() => setEditing(null)}
          onUpdated={handleUpdated}
        />
      )}
    </PageShell>
  )
}
