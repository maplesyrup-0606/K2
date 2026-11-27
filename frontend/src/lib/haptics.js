// Tiny taps of feedback on device; a silent no-op on the web. Fire and
// forget — never await this on a user-visible path.
import { isNative } from './native'

export async function haptic(kind = 'light') {
  if (!isNative) return
  try {
    const { Haptics, ImpactStyle, NotificationType } = await import('@capacitor/haptics')
    if (kind === 'success') await Haptics.notification({ type: NotificationType.Success })
    else if (kind === 'selection') await Haptics.selectionChanged()
    else await Haptics.impact({ style: kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light })
  } catch {
    // Device without a haptic engine, or the plugin missing from this build.
  }
}
