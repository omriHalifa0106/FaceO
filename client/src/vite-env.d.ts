/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  readonly VITE_R2_PUBLIC_URL: string;
  /** Face service (worker on Modal): enrollment and hand-marked faces. */
  readonly VITE_FACE_WORKER_URL?: string;
  /** Deployed web address for invite links and auth emails (required for the native app build). */
  readonly VITE_PUBLIC_APP_URL?: string;
  /** Google API key for importing publicly shared Drive links (Drive API only). Optional: no key = feature hidden. */
  readonly VITE_GOOGLE_API_KEY?: string;
  /** Cloudflare Turnstile site key. Set it when CAPTCHA is on in Supabase Auth; empty = no CAPTCHA. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
