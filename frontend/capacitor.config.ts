import type { CapacitorConfig } from '@capacitor/cli'

// CAP_DEV=1 (set by `npm run build:native:dev`) builds a shell for local
// development: the WebView may call the plain-HTTP dev backend declared in
// .env.native.local (10.0.2.2 from the Android emulator). Never set it for a
// store build — release builds keep the mixed-content block.
const devShell = process.env.CAP_DEV === '1'

const config: CapacitorConfig = {
  appId: 'com.k2bouldering.app',
  appName: 'K2',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: devShell,
  },
  ios: {
    contentInset: 'never',
  },
  plugins: {
    Keyboard: {
      resize: 'native',
      resizeOnFullScreen: true,
    },
    StatusBar: {
      overlaysWebView: true,
      style: 'DEFAULT',
    },
  },
}

export default config
