import { getAuthToken, clearAuthToken } from './lib/authToken'

// Empty on the web, where nginx serves the API from the same origin (and the
// Vite dev server proxies /api and /media). The native builds bundle the
// frontend and set VITE_API_BASE_URL to the API host.
const BASE_URL = import.meta.env.VITE_API_BASE_URL ?? ''
// Native builds set this to their store version so the server can refuse
// builds too old for the current API (426). The web build leaves it unset.
const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? ''
export const UPDATE_REQUIRED_EVENT = 'k2:update-required'

// Resolves a server-side media reference to a fetchable URL. Accepts both
// shapes the API hands out — avatar_url ("/media/<id>/avatar-<uuid>.jpg") and
// photo_path ("<id>/<uuid>.jpg") — and leaves absolute URLs (Google avatars),
// blob: previews and data: URIs untouched.
export function mediaUrl(reference) {
  if (!reference) return reference
  if (/^(?:[a-z]+:)?\/\//i.test(reference) || /^(?:blob|data):/i.test(reference)) return reference
  return reference.startsWith('/') ? `${BASE_URL}${reference}` : `${BASE_URL}/media/${reference}`
}

// What every caller gets when the server can't be reached at all (offline,
// DNS, TLS, CORS). Shaped like a normal failed response so the usual
// `if (!ok) setError(data.error)` paths show something instead of leaving a
// spinner running forever on an unhandled rejection.
export const NETWORK_ERROR = Object.freeze({
  status: 0,
  ok: false,
  networkError: true,
  data: { error: 'Can’t reach K2 right now. Check your connection and try again.' },
})

async function request(path, options = {}) {
  const isFormData = options.body instanceof FormData
  const token = getAuthToken()
  let res
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      credentials: 'include',
      ...options,
      headers: {
        // Let the browser set the Content-Type (with boundary) for multipart
        ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(APP_VERSION ? { 'X-K2-Client-Version': APP_VERSION } : {}),
        ...(options.headers || {}),
      },
    })
  } catch (error) {
    console.error(`[api] ${options.method || 'GET'} ${path} failed:`, error)
    return NETWORK_ERROR
  }
  if (res.status === 426) window.dispatchEvent(new Event(UPDATE_REQUIRED_EVENT))
  let data = null
  try {
    data = await res.json()
  } catch {
    // no body
  }
  return { status: res.status, ok: res.ok, data }
}

export const api = {
  baseUrl: BASE_URL,
  loginUrl: `${BASE_URL}/api/auth/google/login`,
  appleLoginUrl: `${BASE_URL}/api/auth/apple/login`,
  // Hides the Apple button until a real Apple Developer integration is
  // configured server-side — set VITE_APPLE_ENABLED=true once ready.
  appleEnabled: import.meta.env.VITE_APPLE_ENABLED === 'true',
  getMe: () => request('/api/auth/me'),
  // The server revokes the bearer token it was shown; forget our copy too so
  // the next request from a native build is anonymous rather than a 401.
  logout: async () => {
    const res = await request('/api/auth/logout', { method: 'POST' })
    clearAuthToken()
    return res
  },
  signup: (email, password, displayName, acceptTerms) =>
    request('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, display_name: displayName, accept_terms: acceptTerms === true }),
    }),
  getHealth: () => request('/api/health'),
  // Native (Capacitor) sign-in: the device's Google/Apple SDK produced the ID
  // token; the server verifies it and returns a user payload plus bearer token.
  nativeGoogleLogin: (idToken, client) =>
    request('/api/auth/google/native', {
      method: 'POST',
      body: JSON.stringify({ id_token: idToken, client }),
    }),
  nativeAppleLogin: (idToken, fullName, client) =>
    request('/api/auth/apple/native', {
      method: 'POST',
      body: JSON.stringify({ id_token: idToken, full_name: fullName, client }),
    }),
  // `issueToken` asks for a bearer token in the response (native builds only;
  // the web keeps the cookie). `client` is a label stored with the token.
  login: (email, password, { issueToken = false, client } = {}) =>
    request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, ...(issueToken ? { issue_token: true, client } : {}) }),
    }),
  verifyEmail: (token) =>
    request('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  resendVerification: (email) =>
    request('/api/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  forgotPassword: (email) =>
    request('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  resetPassword: (token, newPassword) =>
    request('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, new_password: newPassword }),
    }),
  updateMe: (body) =>
    request('/api/users/me', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  updateAvatar: (file) => {
    const fd = new FormData()
    fd.append('photo', file)
    return request('/api/users/me/avatar', { method: 'POST', body: fd })
  },
  // Permanent. The server insists on the username being echoed back.
  deleteAccount: async (confirm) => {
    const res = await request('/api/users/me', {
      method: 'DELETE',
      body: JSON.stringify({ confirm }),
    })
    if (res.ok) clearAuthToken()
    return res
  },
  sendFeedback: ({ category, message, page, photos }) => {
    const fd = new FormData()
    fd.append('category', category)
    fd.append('message', message)
    if (page) fd.append('page', page)
    photos.forEach((photo) => fd.append('photos', photo))
    return request('/api/feedback', { method: 'POST', body: fd })
  },
  createPost: (formData) =>
    request('/api/posts', {
      method: 'POST',
      body: formData,
    }),
  listPosts: (offset = 0, limit = 20, feed = 'all') =>
    request(`/api/posts?offset=${offset}&limit=${limit}&feed=${feed}`),
  getPost: (id) => request(`/api/posts/${id}`),
  deletePost: (id) =>
    request(`/api/posts/${id}`, { method: 'DELETE' }),
  updatePost: (id, body) =>
    request(`/api/posts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  addReaction: (postId, emoji) =>
    request(`/api/posts/${postId}/reactions`, {
      method: 'POST',
      body: JSON.stringify({ emoji }),
    }),
  removeReaction: (postId, emoji) =>
    request(`/api/posts/${postId}/reactions/${encodeURIComponent(emoji)}`, {
      method: 'DELETE',
    }),
  listComments: (postId) => request(`/api/posts/${postId}/comments`),
  addComment: (postId, body, replyToCommentId = null) =>
    request(`/api/posts/${postId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body, reply_to_comment_id: replyToCommentId }),
    }),
  updateComment: (commentId, body) =>
    request(`/api/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ body }),
    }),
  deleteComment: (commentId) =>
    request(`/api/comments/${commentId}`, { method: 'DELETE' }),
  searchUsers: (q) =>
    request(`/api/users?q=${encodeURIComponent(q)}`),
  inviteByEmail: (email) =>
    request('/api/invites', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  getUserProfile: (username) =>
    request(`/api/users/${username}`),
  followUser: (username) =>
    request(`/api/users/${username}/follow`, { method: 'POST' }),
  unfollowUser: (username) =>
    request(`/api/users/${username}/follow`, { method: 'DELETE' }),
  listFollowing: () => request('/api/users/me/following'),
  listFollowers: (username, offset = 0, limit = 50) =>
    request(`/api/users/${username}/followers?offset=${offset}&limit=${limit}`),
  listUserFollowing: (username, offset = 0, limit = 50) =>
    request(`/api/users/${username}/following?offset=${offset}&limit=${limit}`),
  listUserPosts: (username, offset = 0, limit = 20) =>
    request(`/api/users/${username}/posts?offset=${offset}&limit=${limit}`),
  getUserStats: (username, window = '30d') =>
    request(`/api/users/${username}/stats?window=${window}`),
  listFeedSessions: (offset = 0, limit = 20, feed = 'all') =>
    request(`/api/sessions?offset=${offset}&limit=${limit}&feed=${feed}`),
  listUserSessions: (username, offset = 0, limit = 30) =>
    request(`/api/users/${username}/sessions?offset=${offset}&limit=${limit}`),
  getUserSession: (username, date) =>
    request(`/api/users/${username}/sessions/${date}`),
  // postId null clears the pick and falls back to the highest-graded climb.
  setSessionCover: (date, postId) =>
    request(`/api/users/me/sessions/${date}/cover`, {
      method: 'PUT',
      body: JSON.stringify({ post_id: postId }),
    }),
  listGyms: () => request('/api/gyms'),
  favoriteGym: (id) => request(`/api/gyms/${id}/favorite`, { method: 'POST' }),
  unfavoriteGym: (id) => request(`/api/gyms/${id}/favorite`, { method: 'DELETE' }),
  searchGymPlaces: (query, session, { broad = false } = {}) => {
    const params = new URLSearchParams({ q: query, session })
    if (broad) params.set('broad', '1')
    return request(`/api/gyms/search?${params}`)
  },
  addGymFromPlace: (placeId, session) =>
    request('/api/gyms', {
      method: 'POST',
      body: JSON.stringify({ place_id: placeId, session }),
    }),
  pushPublicKey: () => request('/api/push/public-key'),
  subscribePush: (subscription) =>
    request('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(subscription),
    }),
  unsubscribePush: (endpoint) =>
    request('/api/push/subscribe', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    }),
  // Native apps: Firebase Cloud Messaging registration tokens.
  registerDevice: (platform, token) =>
    request('/api/push/devices', {
      method: 'POST',
      body: JSON.stringify({ platform, token }),
    }),
  unregisterDevice: (token) =>
    request('/api/push/devices', {
      method: 'DELETE',
      body: JSON.stringify({ token }),
    }),
  addGym: ({ name, city, country }) =>
    request('/api/admin/gyms', {
      method: 'POST',
      body: JSON.stringify({ name, city, country }),
    }),
  updateGym: (id, { name, city, country }) =>
    request(`/api/admin/gyms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, city, country }),
    }),
  removeGym: (id) =>
    request(`/api/admin/gyms/${id}`, { method: 'DELETE' }),
  // Moderation
  reportContent: ({ targetType, targetId, reason, details }) =>
    request('/api/reports', {
      method: 'POST',
      body: JSON.stringify({ target_type: targetType, target_id: targetId, reason, details: details || null }),
    }),
  blockUser: (username) => request(`/api/users/${username}/block`, { method: 'POST' }),
  unblockUser: (username) => request(`/api/users/${username}/block`, { method: 'DELETE' }),
  listBlocked: () => request('/api/users/me/blocked'),
  listReports: (status = 'open') => request(`/api/admin/reports?status=${status}`),
  resolveReport: (id, action) =>
    request(`/api/admin/reports/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  unbanUser: (userId) => request(`/api/admin/users/${userId}/ban`, { method: 'DELETE' }),
  listAdmins: () => request('/api/admin/admins'),
  addAdmin: (identifier) =>
    request('/api/admin/admins', {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    }),
  listPlans: () => request('/api/plans'),
  createPlan: (body) =>
    request('/api/plans', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  joinPlan: (planId) =>
    request(`/api/plans/${planId}/attendees`, { method: 'POST' }),
  leavePlan: (planId) =>
    request(`/api/plans/${planId}/attendees`, { method: 'DELETE' }),
  updatePlan: (planId, body) =>
    request(`/api/plans/${planId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deletePlan: (planId) =>
    request(`/api/plans/${planId}`, { method: 'DELETE' }),
  listNotifications: (offset = 0, limit = 20) =>
    request(`/api/notifications?offset=${offset}&limit=${limit}`),
  markNotificationsRead: (ids) =>
    request('/api/notifications/read', {
      method: 'POST',
      body: JSON.stringify(ids ? { ids } : {}),
    }),
}
