// src/components/Captcha.tsx — Cloudflare Turnstile, for auth calls that
// Supabase protects with CAPTCHA (Dashboard → Authentication → Attack Protection).
//
// Off unless VITE_TURNSTILE_SITE_KEY is set: then nothing renders and callers
// send no token. Once CAPTCHA is turned on in Supabase, EVERY auth call that
// creates or signs in a user needs a token (guest, sign in, sign up, reset).
import { useEffect, useRef, useState, type ReactNode } from 'react';

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '';
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

// eslint-disable-next-line react-refresh/only-export-components
export const captchaEnabled = SITE_KEY !== '';

interface Turnstile {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let scriptPromise: Promise<Turnstile> | null = null;
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<Turnstile>((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SCRIPT_URL;
    el.async = true;
    el.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load')));
    el.onerror = () => {
      scriptPromise = null;
      reject(new Error('Turnstile did not load'));
    };
    document.head.appendChild(el);
  });
  return scriptPromise;
}

/**
 * Renders the (usually invisible) Turnstile check and reports its token.
 * The token is single-use: bump `resetKey` after each auth call to get a new one.
 */
export default function Captcha({ onToken, resetKey = 0 }: { onToken: (token: string | null) => void; resetKey?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  useEffect(() => {
    onTokenRef.current = onToken;
  });

  useEffect(() => {
    if (!captchaEnabled || !box.current) return;
    let cancelled = false;
    loadTurnstile()
      .then((ts) => {
        if (cancelled || !box.current) return;
        widget.current = ts.render(box.current, {
          sitekey: SITE_KEY,
          callback: (token: string) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => onTokenRef.current(null),
        });
      })
      .catch(() => onTokenRef.current(null));
    return () => {
      cancelled = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, []);

  useEffect(() => {
    if (resetKey > 0 && widget.current) {
      onTokenRef.current(null);
      window.turnstile?.reset(widget.current);
    }
  }, [resetKey]);

  if (!captchaEnabled) return null;
  return <div ref={box} className="flex justify-center" />;
}

/**
 * CAPTCHA state for one form: render `element` inside it, pass `token` to the
 * auth call, then `reset()` (tokens are single-use). `ready` is false until
 * the check passed (always true when CAPTCHA is off).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useCaptcha(): { token: string | undefined; ready: boolean; reset: () => void; element: ReactNode } {
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  return {
    token: token ?? undefined,
    ready: !captchaEnabled || !!token,
    reset: () => setResetKey((n) => n + 1),
    element: <Captcha onToken={setToken} resetKey={resetKey} />,
  };
}
