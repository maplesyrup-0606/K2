import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import './index.css'
import App from './App.jsx'
import { applyTheme } from './theme'
import { isNative } from './lib/native'

// Apply the saved (or system) theme before React mounts so there's no flash
applyTheme()

// Explicit registration (replaces the plugin's auto-injected <script>) so
// lib/push.js has a real ServiceWorkerRegistration to call
// pushManager.subscribe() against via navigator.serviceWorker.ready.
// Not inside the native shell: the bundle is already on disk there, Web Push
// doesn't exist in WKWebView, and a stale precache would fight app updates.
if (!isNative) registerSW({ immediate: true })

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
