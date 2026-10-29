const STORAGE_KEY = 'k2-feedback-prompt'
const POSTS_BEFORE_PROMPT = 3
const MIN_DAYS_BETWEEN_PROMPTS = 14
const MS_PER_DAY = 24 * 60 * 60 * 1000

const DEFAULT_STATE = { posts: 0, lastShownAt: null }

function readState() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY))
    // Wrong-shaped values (hand-edited, older build) would make the counter
    // NaN, and NaN comparisons would show the banner after every post.
    if (!stored || !Number.isFinite(stored.posts)) return DEFAULT_STATE
    return {
      posts: stored.posts,
      lastShownAt: Number.isFinite(stored.lastShownAt) ? stored.lastShownAt : null,
    }
  } catch {
    return DEFAULT_STATE
  }
}

function writeState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // localStorage unavailable (private mode, blocked) — the throttle just
    // resets next visit, which at worst shows the banner a little too often.
  }
}

// Call once per posting batch. Returns true when the feedback banner should
// show: enough posts since the last prompt, and not within the cooldown. Per
// device on purpose — it's a nudge, not state worth syncing.
export function shouldPromptAfterPost() {
  const state = readState()
  const posts = state.posts + 1
  const coolingDown =
    state.lastShownAt != null && Date.now() - state.lastShownAt < MIN_DAYS_BETWEEN_PROMPTS * MS_PER_DAY
  if (posts < POSTS_BEFORE_PROMPT || coolingDown) {
    writeState({ ...state, posts })
    return false
  }
  writeState({ posts: 0, lastShownAt: Date.now() })
  return true
}
