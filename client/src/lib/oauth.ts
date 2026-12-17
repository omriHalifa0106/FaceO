// src/lib/oauth.ts — "Continue with Google": sign in, sign up, and turning a
// guest into a real account (linking Google keeps the same user id).
//
// Web: the browser leaves for Google and comes back to `returnTo`;
// supabase-js reads the session from the URL (detectSessionInUrl).
//
// Native app: Google refuses to sign in inside a WebView, so the page opens in
// the system browser (Custom Tab) and comes back through the deep link
// com.faceo.app://auth-callback (intent filter in AndroidManifest.xml). The
// tokens arrive in the link's fragment (implicit flow) and are stored with
// setSession. Supabase must list that link under Auth → URL Configuration →
// Redirect URLs.
import { Capacitor } from '@capacitor/core';
import { supabase } from '@/lib/supabaseClient';
import { attempt, type Result } from '@/lib/result';

export const NATIVE_AUTH_CALLBACK = 'com.faceo.app://auth-callback';
const RETURN_KEY = 'faceo.authReturnTo';
const ERROR_KEY = 'faceo.authError';
const isNative = Capacitor.isNativePlatform();

// Supabase messages for the cases a user can fix, in words the i18n layer translates.
function friendly(err: { code?: string; message?: string }): Error {
  if (err.code === 'identity_already_exists') {
    return Object.assign(new Error('This Google account already belongs to another FaceO account. Sign in with it instead.'), { code: err.code });
  }
  return Object.assign(new Error(err.message ?? 'Google sign-in failed'), { code: err.code });
}

async function openProvider(getUrl: (redirectTo: string, skipBrowserRedirect: boolean) => Promise<{ url: string | null; error: unknown }>, returnTo: string) {
  if (!isNative) {
    const { error } = await getUrl(`${window.location.origin}${returnTo}`, false);
    if (error) throw friendly(error as { code?: string; message?: string });
    return; // the page is navigating away
  }
  localStorage.setItem(RETURN_KEY, returnTo);
  const { url, error } = await getUrl(NATIVE_AUTH_CALLBACK, true);
  if (error) throw friendly(error as { code?: string; message?: string });
  if (!url) throw new Error('Google sign-in failed');
  const { Browser } = await import('@capacitor/browser');
  await Browser.open({ url });
}

/** Sign in or sign up with Google, then come back to `returnTo` (an in-app path). */
export function signInWithGoogle(returnTo: string): Promise<Result<true>> {
  return attempt(async () => {
    await openProvider(async (redirectTo, skipBrowserRedirect) => {
      const { data, error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo, skipBrowserRedirect } });
      return { url: data?.url ?? null, error };
    }, returnTo);
    return true as const;
  }, 'Google sign-in failed');
}

/**
 * Guest → real account: link Google to the current (anonymous) user. Same user
 * id afterwards, so groups, face profile and photos stay. Needs "Manual
 * linking" turned on in Supabase Auth.
 */
export function linkGoogle(returnTo: string): Promise<Result<true>> {
  return attempt(async () => {
    await openProvider(async (redirectTo, skipBrowserRedirect) => {
      const { data, error } = await supabase.auth.linkIdentity({ provider: 'google', options: { redirectTo, skipBrowserRedirect } });
      return { url: data?.url ?? null, error };
    }, returnTo);
    return true as const;
  }, 'Could not connect your Google account');
}

/** An error the native callback brought back (shown once, then cleared). */
export function takeNativeAuthError(): string | null {
  const msg = localStorage.getItem(ERROR_KEY);
  if (msg) localStorage.removeItem(ERROR_KEY);
  return msg;
}

/**
 * Native only: listen for com.faceo.app://auth-callback#access_token=...
 * Call once at startup.
 */
export async function initNativeAuthCallback(): Promise<void> {
  if (!isNative) return;
  const { App } = await import('@capacitor/app');
  await App.addListener('appUrlOpen', ({ url }) => {
    if (!url.startsWith(NATIVE_AUTH_CALLBACK)) return;
    void (async () => {
      const { Browser } = await import('@capacitor/browser');
      void Browser.close().catch(() => undefined); // already closed on some devices

      const parsed = new URL(url);
      const params = new URLSearchParams(parsed.hash.replace(/^#/, ''));
      for (const [k, v] of parsed.searchParams) if (!params.has(k)) params.set(k, v);

      const accessToken = params.get('access_token');
      const refreshToken = params.get('refresh_token');
      const errorCode = params.get('error_code') ?? params.get('error');
      if (accessToken && refreshToken) {
        const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
        if (error) localStorage.setItem(ERROR_KEY, error.message);
      } else if (errorCode) {
        localStorage.setItem(ERROR_KEY, friendly({ code: errorCode, message: params.get('error_description') ?? undefined }).message);
      }

      const returnTo = localStorage.getItem(RETURN_KEY) || '/';
      localStorage.removeItem(RETURN_KEY);
      // Full reload on the target page: every screen starts from the new session.
      window.location.replace(returnTo);
    })();
  });
}
