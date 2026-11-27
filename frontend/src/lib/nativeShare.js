// Sharing a generated image from inside the Capacitor shells. The web share
// API with files is unreliable in web views, so on device the image is
// written to the app's cache directory and handed to the OS share sheet.
import { isNative } from './native'

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(blob)
  })
}

export function looksLikeCancel(error) {
  return /cancel|abort/i.test(`${error?.name ?? ''} ${error?.message ?? error ?? ''}`)
}

// Resolves when the share sheet closes. Rejects on failure; a dismissed
// sheet rejects with something looksLikeCancel() recognises.
export async function shareImageNatively(blob, filename) {
  if (!isNative) throw new Error('shareImageNatively called outside the native shell')
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share'),
  ])
  const { uri } = await Filesystem.writeFile({
    path: filename,
    data: await blobToBase64(blob),
    directory: Directory.Cache,
  })
  await Share.share({ files: [uri] })
}
