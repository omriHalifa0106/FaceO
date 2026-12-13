import type { CapacitorConfig } from '@capacitor/cli';

// Native Android/iOS shell around the same web build (dist/).
// The app is served from https://localhost inside the WebView: add that origin
// to the R2 bucket CORS policy, and set VITE_PUBLIC_APP_URL so invite links
// and auth emails point at the deployed site instead.
const config: CapacitorConfig = {
  appId: 'com.faceo.app',
  appName: 'FaceO',
  webDir: 'dist',
  android: {
    // Uploads go to R2 over https; never allow plain-http content in the WebView.
    allowMixedContent: false,
  },
};

export default config;
