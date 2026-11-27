// A small in-memory cache of fetched screens, keyed by string, for
// stale-while-revalidate: a page the user has seen paints instantly from
// here and refreshes quietly in the background. Lives for the app session
// only; nothing here is authoritative, the server is.
const cache = new Map()

export function readCache(key) {
  return cache.get(key)
}

export function writeCache(key, value) {
  cache.set(key, value)
  return value
}

export function invalidateCache(prefix = '') {
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key)
  }
}
