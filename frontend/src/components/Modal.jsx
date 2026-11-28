// Shared overlay: a bottom sheet on phones, a centred dialog from `sm` up.
// Respects the device safe areas — the web view extends under the status
// bar and home indicator (viewport-fit=cover), so without the insets a
// sheet's close button sits under the notch and its last button under the
// home indicator. The sheet scrolls internally and never grows past the
// space left by the insets.
export default function Modal({
  as: Container = 'div',
  maxWidth = 'max-w-md',
  dvh = false,
  overscrollContain = false,
  children,
  ...containerProps
}) {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center sm:p-4"
      style={{ paddingTop: 'max(env(safe-area-inset-top), 0.5rem)' }}
    >
      <Container
        className={`bg-white dark:bg-stone-900 rounded-t-2xl sm:rounded-2xl ${maxWidth} w-full p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-6 ${
          dvh ? 'max-h-full' : 'max-h-full sm:max-h-[90vh]'
        } overflow-y-auto${overscrollContain ? ' overscroll-contain' : ''} shadow-xl`}
        {...containerProps}
      >
        {children}
      </Container>
    </div>
  )
}
