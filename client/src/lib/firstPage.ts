// src/lib/firstPage.ts — a head start for an event's photos.
//
// Opening an event loads the profile, then the event, then its photos, then the
// thumbnails, each waiting for the one before. The photo list only needs the
// event's id, so it is requested right away, with the first thumbnails behind it.
// Opening an event link does the same for the event itself.
import { Group, Photo } from '@/api/entities';
import { supabase, r2PublicUrl } from '@/lib/supabaseClient';
import type { Result } from '@/lib/result';
import type { GroupSummary, Photo as PhotoRow, UUID } from '@/types';

export const GROUP_PAGE_SIZE = 60;
export const HIDE_SIMILAR_KEY = 'faceo.hideSimilar';
/** Thumbnails of roughly the first screen. */
const FIRST_SCREEN = 12;
/** Older than this, ask again. */
const FRESH_MS = 15_000;

let primed: { key: string; at: number; result: Promise<Result<PhotoRow[]>> } | null = null;

const keyOf = (userId: UUID, groupId: UUID, hideSimilar: boolean) => `${userId}|${groupId}|${hideSimilar}`;

function hideSimilarFor(userId: UUID): boolean {
  try {
    return localStorage.getItem(`${HIDE_SIMILAR_KEY}:${userId}`) === '1'; // see useStoredFlag
  } catch {
    return false;
  }
}

export async function primeGroupPhotos(groupId: UUID): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user.id;
  if (!userId) return;
  const hideSimilar = hideSimilarFor(userId);
  const key = keyOf(userId, groupId, hideSimilar);
  if (primed?.key === key && Date.now() - primed.at < FRESH_MS) return;
  const result = Photo.listByGroup(groupId, 'all', { limit: GROUP_PAGE_SIZE, offset: 0 }, { hideSimilar });
  primed = { key, at: Date.now(), result };
  const rows = (await result).data ?? [];
  for (const photo of rows.slice(0, FIRST_SCREEN)) {
    const src = r2PublicUrl(photo.thumb_key);
    if (!src) continue;
    const img = new Image();
    img.fetchPriority = 'high';
    img.src = src;
  }
}

/** The list requested early, once; null if there is none for exactly this view. */
export function takePrimed(userId: UUID, groupId: UUID, hideSimilar: boolean): Promise<Result<PhotoRow[]>> | null {
  if (!primed || primed.key !== keyOf(userId, groupId, hideSimilar) || Date.now() - primed.at > FRESH_MS) return null;
  const { result } = primed;
  primed = null;
  return result;
}

let primedGroup: { groupId: UUID; at: number; result: Promise<Result<GroupSummary>> } | null = null;

/** The event requested at startup, once; null if there is none. */
export function takePrimedGroup(groupId: UUID): Promise<Result<GroupSummary>> | null {
  const early = primedGroup;
  primedGroup = null;
  return early && early.groupId === groupId && Date.now() - early.at < FRESH_MS ? early.result : null;
}

async function primeGroup(groupId: UUID): Promise<void> {
  const { data } = await supabase.auth.getSession();
  if (data.session) primedGroup = { groupId, at: Date.now(), result: Group.get(groupId) };
}

/** At startup: the page being opened may already be an event. */
export function primeFromUrl(path: string) {
  const id = path.match(/^\/groups\/([0-9a-f-]{36})$/i)?.[1];
  if (!id) return;
  void primeGroup(id);
  void primeGroupPhotos(id);
}
