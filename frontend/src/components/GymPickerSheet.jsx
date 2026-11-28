import { useState, useEffect, useRef } from 'react'
import { api } from '../api'

function StarIcon({ filled }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  )
}

const PLACE_SEARCH_MIN_CHARS = 3
// Wait for a pause in typing so each keystroke doesn't spend a Google call.
const PLACE_SEARCH_DEBOUNCE_MS = 350

function newPlacesSession() {
  return crypto.randomUUID()
}

// onGymAdded is optional: without it the sheet only picks from `gyms`.
export default function GymPickerSheet({ gyms, gymId, onSelect, open, onClose, onToggleFavorite, onGymAdded }) {
  const [search, setSearch] = useState('')
  const [mounted, setMounted] = useState(open)
  const [adding, setAdding] = useState(false)
  const [broad, setBroad] = useState(false)
  // The latest finished search, tagged with the query it answered.
  const [placeSearch, setPlaceSearch] = useState({ key: null, results: [], error: '' })
  const [addError, setAddError] = useState('')
  const [savingPlaceId, setSavingPlaceId] = useState(null)
  const inputRef = useRef(null)
  // One Google "session" spans the searches and the final pick, which Google
  // bills as a single lookup. Rotated when add mode is entered and after a
  // successful add (the sheet closes, so nothing re-searches) — never after a
  // failed add, where a new value would re-run the search effect and spend
  // another billed autocomplete for the same query.
  const [placesSession, setPlacesSession] = useState(newPlacesSession)

  // Keep mounted during open; unmount after close animation so iOS releases scroll tracking
  useEffect(() => {
    if (open) {
      setMounted(true)
      setSearch('')
      setAdding(false)
      setTimeout(() => inputRef.current?.focus(), 50)
    } else {
      const t = setTimeout(() => setMounted(false), 200)
      return () => clearTimeout(t)
    }
  }, [open])

  const placeQuery = search.trim()
  const searchKey = adding && placeQuery.length >= PLACE_SEARCH_MIN_CHARS ? `${broad}:${placeQuery}` : null
  useEffect(() => {
    if (searchKey == null) return
    let cancelled = false
    const timer = setTimeout(async () => {
      let outcome
      try {
        const { ok, data } = await api.searchGymPlaces(placeQuery, placesSession, { broad })
        outcome = { results: ok ? data.results : [], error: ok ? '' : (data?.error || "Couldn't search right now") }
      } catch {
        // fetch itself rejected (offline, backend restarting). Without this
        // the key never updates and the sheet shows "Searching…" forever.
        outcome = { results: [], error: "Couldn't search right now" }
      }
      if (cancelled) return
      setPlaceSearch({ key: searchKey, ...outcome })
    }, PLACE_SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [searchKey, placeQuery, broad, placesSession])

  const placesLoading = searchKey != null && placeSearch.key !== searchKey
  const places = placeSearch.key === searchKey ? placeSearch.results : []
  const placesError = addError || (placeSearch.key === searchKey ? placeSearch.error : '')

  if (!mounted) return null

  function startAdding() {
    setAdding(true)
    setBroad(false)
    setAddError('')
    setPlacesSession(newPlacesSession())
    inputRef.current?.focus()
  }

  // The backdrop and ✕ ignore taps while an add is in flight: closing then
  // would clear the caller's "which card is this for", so the gym that
  // arrives a second later would be dropped — or land on another card.
  function closeIfIdle() {
    if (savingPlaceId == null) onClose()
  }

  function selectGym(gym) {
    // A gym that exists server-side but isn't in this picker's list (someone
    // added it after the composer loaded) would otherwise be selected as a
    // bare id the UI can't name.
    if (onGymAdded && !gyms.some((known) => known.id === gym.id)) onGymAdded(gym)
    setAdding(false)
    onSelect(String(gym.id))
    onClose()
  }

  async function pickPlace(place) {
    if (savingPlaceId) return
    // Already a gym here: just select it, no Google call or add needed.
    if (place.gym) {
      selectGym(place.gym)
      return
    }
    setSavingPlaceId(place.place_id)
    setAddError('')
    let result
    try {
      result = await api.addGymFromPlace(place.place_id, placesSession)
    } catch {
      // fetch itself rejected; without this savingPlaceId would stay set and
      // every row would read "Adding…" until the composer was closed.
      result = { ok: false, data: null }
    } finally {
      setSavingPlaceId(null)
    }
    if (!result.ok) {
      setAddError(result.data?.error || "Couldn't add that gym")
      return
    }
    setPlacesSession(newPlacesSession())
    selectGym(result.data)
  }

  function renderPlaces() {
    if (placeQuery.length < PLACE_SEARCH_MIN_CHARS) {
      return (
        <div className="px-4 py-8 text-center text-sm text-stone-400 dark:text-stone-500">
          Type the gym's name to search Google Maps
        </div>
      )
    }
    return (
      <>
        {placesError && (
          <p className="px-4 py-3 text-sm text-red-600 dark:text-red-400">{placesError}</p>
        )}
        {!placesError && !placesLoading && places.length === 0 && (
          <div className="px-4 py-6 text-center text-sm text-stone-400 dark:text-stone-500">No places found</div>
        )}
        {places.map((place) => (
          <button
            key={place.place_id}
            type="button"
            onClick={() => pickPlace(place)}
            disabled={savingPlaceId != null}
            className="w-full px-4 py-3 text-left hover:bg-stone-50 dark:hover:bg-stone-800 transition-colors disabled:opacity-50"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium text-stone-900 dark:text-stone-100">{place.name}</span>
              {savingPlaceId === place.place_id ? (
                <span className="shrink-0 text-xs text-stone-400 dark:text-stone-500">Adding…</span>
              ) : place.gym_id != null && (
                <span className="shrink-0 text-xs text-stone-400 dark:text-stone-500">Already added</span>
              )}
            </div>
            {place.address && (
              <div className="text-xs text-stone-400 dark:text-stone-500">{place.address}</div>
            )}
          </button>
        ))}
        {placesLoading && (
          <div className="px-4 py-3 text-center text-xs text-stone-400 dark:text-stone-500">Searching…</div>
        )}
        {!broad && !placesLoading && (
          <button
            type="button"
            onClick={() => setBroad(true)}
            className="w-full px-4 py-3 text-xs text-stone-500 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 underline"
          >
            Not seeing your gym? Search all places
          </button>
        )}
      </>
    )
  }

  const addGymButton = onGymAdded && (
    <button
      type="button"
      onClick={startAdding}
      className="w-full px-4 py-3 text-left text-sm font-medium text-stone-600 dark:text-stone-300 hover:bg-stone-50 dark:hover:bg-stone-800 transition-colors"
    >
      + Add a gym that's not listed
    </button>
  )

  const q = search.toLowerCase()
  const filtered = gyms.filter((g) => (
    g.name.toLowerCase().includes(q) ||
    (g.city && g.city.toLowerCase().includes(q)) ||
    (g.country && g.country.toLowerCase().includes(q))
  ))

  // Favorites float to the top (alphabetical among themselves), then
  // everything else alphabetical — so a home gym never needs scrolling for.
  const sorted = [...filtered].sort((a, b) => {
    if (a.is_favorite !== b.is_favorite) return a.is_favorite ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  const favoritesCount = sorted.filter((g) => g.is_favorite).length

  function renderRow(g, isFirstFavorite, isFirstNonFavorite) {
    const selected = String(g.id) === gymId
    return (
      <div key={g.id}>
        {isFirstFavorite && (
          <div className="px-4 pt-2 pb-1 text-xs font-medium text-stone-400 dark:text-stone-500 uppercase tracking-wide">
            Favorites
          </div>
        )}
        {isFirstNonFavorite && (
          <div className="px-4 pt-3 pb-1 text-xs font-medium text-stone-400 dark:text-stone-500 uppercase tracking-wide">
            All gyms
          </div>
        )}
        <div
          className={`w-full px-4 py-3 flex items-center justify-between hover:bg-stone-50 dark:hover:bg-stone-800 transition-colors ${
            selected ? 'bg-stone-50 dark:bg-stone-800' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => { onSelect(String(g.id)); onClose() }}
            className="flex-1 text-left min-w-0"
          >
            <div className="text-sm font-medium text-stone-900 dark:text-stone-100">{g.name}</div>
            {g.city && (
              <div className="text-xs text-stone-400 dark:text-stone-500">
                {g.city}{g.country ? `, ${g.country}` : ''}
              </div>
            )}
          </button>

          <div className="flex items-center gap-3 shrink-0 ml-3">
            {onToggleFavorite && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onToggleFavorite(g) }}
                aria-label={g.is_favorite ? 'Remove favorite' : 'Add favorite'}
                className={`p-0.5 transition ${
                  g.is_favorite
                    ? 'text-amber-400 hover:text-amber-500'
                    : 'text-stone-300 dark:text-stone-600 hover:text-stone-400 dark:hover:text-stone-500'
                }`}
              >
                <StarIcon filled={g.is_favorite} />
              </button>
            )}
            {selected && (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="text-stone-900 dark:text-stone-100"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      className={`fixed inset-0 z-[60] flex flex-col justify-end transition-all duration-200 ${
        open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
      }`}
    >
      <div className="absolute inset-0 bg-black/50" onClick={closeIfIdle} />

      <div
        className={`relative bg-white dark:bg-stone-900 rounded-t-2xl flex flex-col shadow-xl max-h-[70vh] pb-[env(safe-area-inset-bottom)] transition-transform duration-200 ease-out ${
          open ? 'translate-y-0' : 'translate-y-full'
        }`}
      >
        {/* Handle */}
        <div className="flex justify-center pt-3 pb-1 shrink-0">
          <div className="w-10 h-1 rounded-full bg-stone-300 dark:bg-stone-600" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-4 pb-3 shrink-0">
          {adding ? (
            <button
              type="button"
              onClick={() => { setAdding(false); setAddError('') }}
              className="text-base font-semibold text-stone-900 dark:text-stone-100"
              aria-label="Back to gym list"
            >
              ‹ Add a gym
            </button>
          ) : (
            <h3 className="text-base font-semibold text-stone-900 dark:text-stone-100">Select gym</h3>
          )}
          <button
            type="button"
            onClick={closeIfIdle}
            className="text-stone-500 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 text-xl leading-none"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Search */}
        <div className="px-4 pb-3 shrink-0">
          <input
            ref={inputRef}
            type="search"
            placeholder={adding ? 'Search Google Maps…' : 'Search gyms…'}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setAddError('') }}
            // This sheet renders inside the Composer's <form>; Enter (or the
            // iOS keyboard's "Search" key) would otherwise submit the post.
            onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }}
            className="w-full px-3 py-2 border border-stone-300 dark:border-stone-700 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-stone-900 bg-white dark:bg-stone-800 text-stone-900 dark:text-stone-100"
          />
        </div>

        {/* List */}
        <div className="overflow-y-auto flex-1 pb-6">
          {adding ? renderPlaces() : (
            <>
              {sorted.length === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-stone-400 dark:text-stone-500">
                  No gyms found
                </div>
              ) : (
                sorted.map((g, i) => renderRow(g, favoritesCount > 0 && i === 0, favoritesCount > 0 && i === favoritesCount))
              )}
              {addGymButton}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
