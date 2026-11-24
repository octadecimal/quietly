import type { CapacitorConfig } from '@capacitor/cli';

const release = process.env.QUIETLY_ANDROID_VARIANT === 'release';
const endpoint = release ? process.env.QUIETLY_ANDROID_RELEASE_API : 'http://127.0.0.1:3001';
const api = endpoint ? new URL(endpoint) : undefined;
if (!api || (release && (api.protocol !== 'https:' || api.hostname === 'localhost')) ||
    api.username || api.password || api.pathname !== '/' || api.search || api.hash) {
  throw new Error('Set QUIETLY_ANDROID_RELEASE_API to an HTTPS backend origin for release.');
}

const config: CapacitorConfig = {
  appId: 'app.quietly.prototype',
  appName: 'Quietly',
  webDir: 'dist',
  loggingBehavior: 'none',
  server: { hostname: 'localhost', androidScheme: release ? 'https' : 'http' },
  android: { webContentsDebuggingEnabled: !release },
  plugins: {
    QuietlySession: { apiOrigin: api.origin },
    SystemBars: { style: 'LIGHT' },
  },
};

export default config;
