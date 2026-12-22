// src/lib/guestInvite.ts — the invite a guest came in through, on this device.
//
// A guest who signs in to an existing account (instead of converting) gets a
// different user, which is not a member of the event yet. Sending them back to
// the same invite link joins it with their real account; their own face
// profile then finds them in the photos.
const KEY = 'faceo.guestInvite';

export function rememberGuestInvite(token: string): void {
  try {
    localStorage.setItem(KEY, token);
  } catch {
    // private mode / storage full: the fallback is just the home page
  }
}

/** In-app path of the invite to return to, or null. */
export function guestInvitePath(): string | null {
  try {
    const token = localStorage.getItem(KEY);
    return token ? `/join/${encodeURIComponent(token)}` : null;
  } catch {
    return null;
  }
}

/** True when `token` is the invite remembered on this device. */
export function isRememberedGuestInvite(token: string): boolean {
  try {
    return localStorage.getItem(KEY) === token;
  } catch {
    return false;
  }
}

export function forgetGuestInvite(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}
