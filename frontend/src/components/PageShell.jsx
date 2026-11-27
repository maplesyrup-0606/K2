export default function PageShell({ header, children }) {
  return (
    <div className="min-h-screen bg-stone-50 dark:bg-stone-950">
      {/* pt-[env(...)]: under the native shell the status bar overlays the
          web view (viewport-fit=cover), so the header pads itself below it;
          on the web the inset is 0. */}
      <header className="border-b border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 sticky top-0 z-30 pt-[env(safe-area-inset-top)]">
        {header}
      </header>
      {children}
    </div>
  )
}
