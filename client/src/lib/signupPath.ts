// src/lib/signupPath.ts — where a new account goes after sign-up.

/** A path inside the app, or "/" for anything else (it can come from the URL). */
export const inAppPath = (path: string | null | undefined): string => (path && /^\/(?![/\\])/.test(path) ? path : '/');

/**
 * An invite has its own selfie step after joining, so go straight back to it.
 * Everyone else gets the optional selfie step, then the page they came for.
 */
export function afterSignUp(from: string | null | undefined): string {
  const path = inAppPath(from);
  if (path.startsWith('/join/')) return path;
  return path === '/' ? '/welcome' : `/welcome?next=${encodeURIComponent(path)}`;
}
