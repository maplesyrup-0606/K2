import { Link } from 'react-router-dom'
import { api } from '../api'
import {
  formatSessionDate,
  formatShortSessionDate,
  gradeLabel,
  outcomeLabel,
  sessionPath,
} from '../lib/sessionFormat'

function mediaUrl(photoPath) {
  return `${api.baseUrl}/media/${photoPath}`
}

function ClimbCountBadge({ count }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-black/45 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-md">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m12 2 9 5-9 5-9-5 9-5Z" />
        <path d="m3 12 9 5 9-5" />
        <path d="m3 17 9 5 9-5" />
      </svg>
      {count}
    </span>
  )
}

// Monochrome stand-ins for the reaction emojis, drawn in currentColor so they
// follow the text color and flip with light/dark mode. Shapes are from Lucide
// (ISC) and Phosphor (MIT); the shocked face is our own.
const STROKE_ICON = {
  width: 14,
  height: 14,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}

const REACTION_ICONS = {
  '🔥': (
    <svg {...STROKE_ICON}>
      <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
    </svg>
  ),
  '💪': (
    <svg {...STROKE_ICON}>
      <path d="M12.409 13.017A5 5 0 0 1 22 15c0 3.866-4 7-9 7-4.077 0-8.153-.82-10.371-2.462-.426-.316-.631-.832-.62-1.362C2.118 12.723 2.627 2 10 2a3 3 0 0 1 3 3 2 2 0 0 1-2 2c-1.105 0-1.64-.444-2-1" />
      <path d="M15 14a5 5 0 0 0-7.584 2" />
      <path d="M9.964 6.825C8.019 7.977 9.5 13 8 15" />
    </svg>
  ),
  '👏': (
    <svg width="14" height="14" viewBox="0 0 256 256" fill="currentColor">
      <path d="M160.22,24V8a8,8,0,0,1,16,0V24a8,8,0,0,1-16,0ZM196.1,41a7.91,7.91,0,0,0,4.17,1.17,8,8,0,0,0,6.84-3.83l8-13.11a8,8,0,0,0-13.68-8.33l-8,13.1A8,8,0,0,0,196.1,41Zm47.51,12.59a8,8,0,0,0-10.08-5.16l-15.06,4.85a8,8,0,0,0,2.46,15.62,8.150,8.150,0,0,0,2.46-.39l15.05-4.85A8,8,0,0,0,243.61,53.55ZM217,97.58a80.22,80.22,0,0,1-10.22,94c-.34,1.73-.72,3.46-1.19,5.18A80.17,80.17,0,0,1,58.77,216L23.5,155a26,26,0,0,1,19.24-38.79l-3-5.2a26,26,0,0,1,19.2-38.78L58.24,71A26,26,0,0,1,95.47,36.53,26.06,26.06,0,0,1,140.3,37l12.26,21.2A26.07,26.07,0,0,1,195.81,61ZM109.07,55l0,0h0l25,43.17a26,26,0,0,1,17.33-10L126.42,45a10,10,0,1,0-17.35,10ZM72.12,63l6.46,11.17a26.05,26.05,0,0,1,17.32-10L89.45,53A10,10,0,1,0,72.12,63Zm111.54,81-20.22-35a10,10,0,0,0-17.74,9.25L158.3,140a8,8,0,0,1-13.87,8l-36.5-63A10,10,0,1,0,90.58,95l26.05,45a8,8,0,0,1-13.87,8L71,93h0l0,0a10,10,0,0,0-17.33,10l35.22,61A8,8,0,0,1,75,172L54.72,137a10,10,0,0,0-17.34,10l35.27,61a64.12,64.12,0,0,0,117.42-15.44A63.52,63.52,0,0,0,183.66,144Zm19.41-38.42L181.93,69A10,10,0,0,0,164.55,79l33,57.05A80.2,80.2,0,0,1,207,161.51,64.23,64.23,0,0,0,203.07,105.58Z" />
    </svg>
  ),
  '😱': (
    <svg {...STROKE_ICON}>
      <circle cx="12" cy="12" r="10" />
      <circle cx="9" cy="9.5" r="1" />
      <circle cx="15" cy="9.5" r="1" />
      <ellipse cx="12" cy="15.5" rx="2" ry="2.5" />
    </svg>
  ),
  '😂': (
    <svg {...STROKE_ICON}>
      <circle cx="12" cy="12" r="10" />
      <path d="M18 13a6 6 0 0 1-6 5 6 6 0 0 1-6-5h12Z" />
      <line x1="9" x2="9.01" y1="9" y2="9" />
      <line x1="15" x2="15.01" y1="9" y2="9" />
    </svg>
  ),
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

// One tile in the profile's Sessions grid: the cover photo, the day's
// headline grade, and where/when it happened.
export function SessionTile({ session }) {
  const { headline } = session
  const grade = gradeLabel(headline.grade_scale, headline.grade_value)
  const label = `${grade} ${outcomeLabel(headline)} on ${formatSessionDate(session.date)}, ${plural(session.climb_count, 'climb')}`

  return (
    <Link
      to={sessionPath(session)}
      aria-label={label}
      className="group relative block aspect-[3/4] overflow-hidden rounded-xl bg-stone-200 dark:bg-stone-800"
    >
      <img
        src={mediaUrl(session.cover.photo_path)}
        alt=""
        loading="lazy"
        className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/10 to-black/25" />
      <div className="absolute right-1.5 top-1.5">
        <ClimbCountBadge count={session.climb_count} />
      </div>
      <div className="absolute inset-x-2 bottom-2 text-white">
        <div className="flex items-baseline gap-1.5">
          <span className="text-2xl font-bold leading-none tracking-tight">{grade}</span>
          <span className="text-[10px] font-medium text-white/80">{outcomeLabel(headline)}</span>
        </div>
        <div className="mt-1 text-[11px] font-medium leading-tight">{formatShortSessionDate(session.date)}</div>
        {session.gym && (
          <div className="truncate text-[10px] leading-tight text-white/70">{session.gym.name}</div>
        )}
      </div>
    </Link>
  )
}

// One session in the home feed. The cover runs full-bleed with the day's
// headline grade as the loudest thing on it; a strip underneath previews the
// other climbs. The cover and the strip both open the session; the climber
// pill is a sibling link (not nested) so each target stays a valid anchor.
export function SessionFeedCard({ session }) {
  const { headline, user, gym } = session
  const previews = session.preview_photos ?? []
  const grade = gradeLabel(headline.grade_scale, headline.grade_value)
  const href = sessionPath(session)
  const hiddenCount = Math.max(0, session.climb_count - 1 - previews.length)
  // Flashes are sends made first try, so they're a subset of the sends.
  let tally = ''
  if (session.send_count > 0) {
    tally = plural(session.send_count, 'send')
    if (session.flash_count === session.send_count) tally += ', all flashed'
    else if (session.flash_count > 0) tally += ` (${session.flash_count} flashed)`
  }
  // Totals across the day's climbs; reacting itself happens on each climb.
  const reactionEntries = Object.entries(session.reaction_counts ?? {})
    .sort(([, countA], [, countB]) => countB - countA)
  const reactionTotal = reactionEntries.reduce((sum, [, count]) => sum + count, 0)
  const commentCount = session.comment_count ?? 0
  const hasEngagement = reactionTotal > 0 || commentCount > 0
  const engagementLabel = [
    reactionTotal > 0 && plural(reactionTotal, 'reaction'),
    commentCount > 0 && plural(commentCount, 'comment'),
  ].filter(Boolean).join(', ')

  return (
    <article className="isolate overflow-hidden rounded-3xl bg-white ring-1 ring-stone-200 dark:bg-stone-900 dark:ring-stone-800">
      <div className="relative aspect-[4/5] bg-stone-200 dark:bg-stone-800">
        <img
          src={mediaUrl(session.cover.photo_path)}
          alt=""
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-black/30" />

        <Link
          to={href}
          aria-label={`${grade} ${outcomeLabel(headline)} on ${formatSessionDate(session.date)}, ${plural(session.climb_count, 'climb')} by ${user.display_name}`}
          className="absolute inset-0"
        />

        <Link
          to={`/u/${user.username}`}
          className="absolute left-3 top-3 flex max-w-[70%] items-center gap-2 rounded-full bg-black/40 py-1 pl-1 pr-3 text-white backdrop-blur-md transition hover:bg-black/55"
        >
          {user.avatar_url ? (
            <img src={user.avatar_url} alt="" className="h-7 w-7 rounded-full object-cover" />
          ) : (
            <span className="h-7 w-7 rounded-full bg-white/30" />
          )}
          <span className="truncate text-sm font-medium">{user.display_name}</span>
        </Link>
        <div className="pointer-events-none absolute right-3 top-3">
          <ClimbCountBadge count={session.climb_count} />
        </div>

        <div className="pointer-events-none absolute inset-x-5 bottom-5 text-white">
          <div className="flex items-center gap-2.5">
            <span className="whitespace-nowrap text-4xl font-extrabold leading-none tracking-tight">{grade}</span>
            <span className="rounded-full bg-white/20 px-2.5 py-1 text-xs font-semibold backdrop-blur-md">
              {outcomeLabel(headline)}
            </span>
          </div>
          <div className="mt-2 text-sm font-semibold">{formatSessionDate(session.date)}</div>
          {gym && <div className="text-xs text-white/70">{gym.name}</div>}
        </div>
      </div>

      {(previews.length > 0 || tally || hasEngagement) && (
        <Link to={href} className="block px-4 py-3 transition hover:bg-stone-50 dark:hover:bg-stone-800/60">
          {(previews.length > 0 || tally) && (
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5">
                {previews.map((photoPath, index) => (
                  <img
                    key={`${photoPath}-${index}`}
                    src={mediaUrl(photoPath)}
                    alt=""
                    loading="lazy"
                    className="h-11 w-11 rounded-lg object-cover bg-stone-200 dark:bg-stone-800"
                  />
                ))}
                {hiddenCount > 0 && (
                  <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-stone-100 text-xs font-semibold text-stone-500 dark:bg-stone-800 dark:text-stone-400">
                    +{hiddenCount}
                  </span>
                )}
              </div>
              {tally && (
                <span className="ml-auto text-xs font-medium text-stone-500 dark:text-stone-400">{tally}</span>
              )}
            </div>
          )}

          {/* Plain text, not chips: these are totals to read, not buttons. */}
          {hasEngagement && (
            <div className={`flex items-center gap-3 text-xs font-medium text-stone-500 dark:text-stone-400 ${previews.length > 0 || tally ? 'mt-2.5' : ''}`}>
              <span className="sr-only">{engagementLabel}</span>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-hidden="true">
                {reactionEntries.map(([emoji, count]) => (
                  <span key={emoji} className="flex items-center gap-1">
                    {/* Anything outside the set falls back to a desaturated emoji. */}
                    {REACTION_ICONS[emoji] ?? <span className="text-sm grayscale">{emoji}</span>}
                    {count}
                  </span>
                ))}
              </div>
              {commentCount > 0 && (
                <span className="ml-auto flex shrink-0 items-center gap-1" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                  </svg>
                  {commentCount}
                </span>
              )}
            </div>
          )}
        </Link>
      )}
    </article>
  )
}
