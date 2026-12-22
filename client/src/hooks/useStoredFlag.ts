// src/hooks/useStoredFlag.ts — a boolean preference kept in localStorage.
// Pass the user id as scope: several people may share a browser, and one
// account's preference must not carry over to another.
import { useState } from 'react';

function read(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

export function useStoredFlag(baseKey: string, scope: string | null | undefined, fallback = false): [boolean, (v: boolean) => void] {
  const key = scope ? `${baseKey}:${scope}` : null;
  // Re-read when the key changes (another account signed in on this tab).
  const [state, setState] = useState(() => ({ key, value: key ? read(key, fallback) : fallback }));
  const value = state.key === key ? state.value : key ? read(key, fallback) : fallback;
  const set = (v: boolean) => {
    setState({ key, value: v });
    if (!key) return; // no user yet: keep it for this page only
    try {
      localStorage.setItem(key, v ? '1' : '0');
    } catch {
      // storage unavailable (private mode): keep it for this session only
    }
  };
  return [value, set];
}
