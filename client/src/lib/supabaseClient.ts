// src/lib/supabaseClient.ts — the single Supabase client for the app
import { createClient } from '@supabase/supabase-js';

function requireEnv(name: keyof ImportMetaEnv): string {
  const value = import.meta.env[name];
  if (!value) {
    throw new Error(`Missing ${name}. Copy client/.env.example to client/.env and fill it in.`);
  }
  return value;
}

/** Reads that get no answer are dropped after this long. */
const READ_TIMEOUT_MS = 20_000;

/**
 * Reads that hang are cancelled, not just ignored: a stuck request keeps its
 * connection busy, and a few of them would block the retry as well.
 * Writes are left alone (cancelling one doesn't tell us whether it happened).
 */
const fetchWithTimeout: typeof fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if ((init?.method ?? 'GET') !== 'GET' || !url.includes('/rest/v1/')) return fetch(input, init);
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (init?.signal?.aborted) stop();
  init?.signal?.addEventListener('abort', stop);
  const timer = setTimeout(stop, READ_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: abort.signal });
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener('abort', stop);
  }
};

export const supabase = createClient(
  requireEnv('VITE_SUPABASE_URL'),
  requireEnv('VITE_SUPABASE_ANON_KEY'),
  {
    global: { fetch: fetchWithTimeout },
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true, // email confirmation / password reset links
    },
  },
);

/** Public URL for an object stored in Cloudflare R2. */
export function r2PublicUrl(key: string | null | undefined): string | null {
  if (!key) return null;
  const base = requireEnv('VITE_R2_PUBLIC_URL').replace(/\/+$/, '');
  return `${base}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Open the connection to the photo host before the first image is requested
 * (DNS + TLS take a few hundred ms). Call once at startup.
 */
export function preconnectPhotoHost(): void {
  try {
    const origin = new URL(requireEnv('VITE_R2_PUBLIC_URL')).origin;
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    link.crossOrigin = 'anonymous'; // downloads fetch() with CORS; plain <img> reuses the DNS/TLS work
    document.head.appendChild(link);
  } catch {
    // a bad URL is reported where images are built
  }
}
