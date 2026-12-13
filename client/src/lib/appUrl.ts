// src/lib/appUrl.ts — the public web address used in links that leave this
// device (invites, auth emails). Inside the native app the page origin is
// https://localhost, which is useless to anyone else, so links must point at
// the deployed site instead.

const configured = import.meta.env.VITE_PUBLIC_APP_URL?.trim().replace(/\/+$/, '');

/** False when links fall back to this page's origin (fine on the web, useless inside the app). */
export const HAS_PUBLIC_APP_URL = !!configured;

/** Base URL for shareable links, without a trailing slash. */
export const PUBLIC_APP_URL: string = configured || window.location.origin;

/** Absolute public link to an in-app path, e.g. publicUrl('/join/abc'). */
export const publicUrl = (path: string) => `${PUBLIC_APP_URL}${path.startsWith('/') ? path : `/${path}`}`;
