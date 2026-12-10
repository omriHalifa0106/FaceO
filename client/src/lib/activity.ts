// src/lib/activity.ts — app-wide "what's new" counters (in-app notifications).
// One shared poll for the whole app: every minute while visible, and right
// away when the user comes back to the tab/app (photos arrive in waves after
// an event). Opening a group marks it seen and drops its counters at once.

import { Activity } from '@/api/entities';
import type { GroupActivity, UUID } from '@/types';

const POLL_MS = 60_000;

export interface ActivitySnapshot {
  byGroup: ReadonlyMap<UUID, GroupActivity>;
  /** Sum of new photos across groups. */
  total: number;
  /** Sum of new photos of me across groups. */
  ofMe: number;
}

const EMPTY: ActivitySnapshot = { byGroup: new Map(), total: 0, ofMe: 0 };
let snapshot: ActivitySnapshot = EMPTY;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let starts = 0;
let inFlight: Promise<void> | null = null;
/** Groups marked seen locally; ignore stale server rows for them until the next refresh confirms. */
const seenLocally = new Set<UUID>();

function set(rows: GroupActivity[]) {
  const byGroup = new Map(rows.filter((r) => !seenLocally.has(r.group_id)).map((r) => [r.group_id, r]));
  let total = 0;
  let ofMe = 0;
  for (const r of byGroup.values()) {
    total += r.new_photos;
    ofMe += r.new_photos_of_me;
  }
  snapshot = { byGroup, total, ofMe };
  listeners.forEach((l) => l());
}

export function refreshActivity(): Promise<void> {
  inFlight ??= Activity.mine()
    .then((res) => {
      if (res.data) set(res.data);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Mark a group seen: counters drop immediately, the server is told in the background. */
export async function markGroupSeen(groupId: UUID): Promise<void> {
  seenLocally.add(groupId);
  set([...snapshot.byGroup.values()]);
  await Activity.markSeen(groupId);
  seenLocally.delete(groupId);
}

const onVisible = () => {
  if (document.visibilityState === 'visible') void refreshActivity();
};

/** Start polling (ref-counted); returns the stop function. Call while signed in. */
export function startActivityPolling(): () => void {
  if (starts++ === 0) {
    void refreshActivity();
    timer = setInterval(() => document.visibilityState === 'visible' && void refreshActivity(), POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
  }
  return () => {
    if (--starts > 0) return;
    if (timer) clearInterval(timer);
    timer = null;
    document.removeEventListener('visibilitychange', onVisible);
    snapshot = EMPTY; // signed out: don't show the previous user's counters
    listeners.forEach((l) => l());
  };
}

export function subscribeActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getActivity = () => snapshot;
