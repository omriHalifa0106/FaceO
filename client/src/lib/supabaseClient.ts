// src/lib/supabaseClient.ts — the single Supabase client for the app
import { createClient } from '@supabase/supabase-js';

function requireEnv(name: keyof ImportMetaEnv): string {
  const value = import.meta.env[name];
  if (!value) {
    throw new Error(`Missing ${name}. Copy client/.env.example to client/.env and fill it in.`);
  }
  return value;
}

export const supabase = createClient(
  requireEnv('VITE_SUPABASE_URL'),
  requireEnv('VITE_SUPABASE_ANON_KEY'),
  {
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
