// Bearer token for the native (Capacitor) builds, where the API is on another
// origin and the session cookie never reaches it. The web build never stores
// one — it keeps using the cookie — so every helper here is a no-op there.
// localStorage reads can throw (private mode, cleared site data), hence the
// try/catch; a lost token just means signing in again.
const STORAGE_KEY = 'k2.authToken'

export function getAuthToken() {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

export function setAuthToken(token) {
  try {
    if (token) localStorage.setItem(STORAGE_KEY, token)
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing to do: the session falls back to the cookie, or to re-login.
  }
}

export function clearAuthToken() {
  setAuthToken(null)
}
