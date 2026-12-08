import type { CapacitorConfig } from '@capacitor/cli';

// The Android wrapper: the built game is bundled into the app, so it runs offline.
const config: CapacitorConfig = {
  appId: 'dev.nikhil.ninetynine',
  appName: '99.99',
  webDir: 'dist',
  android: { allowMixedContent: false },
  server: { androidScheme: 'https' },
};

export default config;
