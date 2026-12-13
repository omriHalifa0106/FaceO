// src/lib/backgroundProcessing.ts — app-wide queue for face scans + thumbnails.
//
// Uploads hand each saved photo (with its original File, so nothing is
// re-downloaded) to this queue and finish right away: the gallery can show the
// new photos while faces are found in the background. The queue is a module
// singleton, so it keeps running when the upload dialog closes or the user
// navigates elsewhere in the app. A page reload drops it; those photos stay
// 'pending' in the DB and the group page's "Scan now" picks them up.

import { processPhoto, type ProcessOutcome } from '@/lib/guestResolution';
import type { AppError } from '@/lib/result';
import type { Photo, UUID } from '@/types';

type QueuedPhoto = Pick<Photo, 'id' | 'group_id' | 'storage_key' | 'thumb_key' | 'face_status'>;

interface Job {
  photo: QueuedPhoto;
  file?: Blob;
  skipFaces: boolean;
}

export interface GroupQueueState {
  /** Jobs finished (ok or failed) since the queue for this group last went idle. */
  done: number;
  total: number;
  failed: number;
  /** Faces found so far in this run. */
  faces: number;
}

export type QueueEvent =
  | { type: 'photo-done'; groupId: UUID; photoId: UUID; outcome: ProcessOutcome }
  | { type: 'photo-failed'; groupId: UUID; photoId: UUID; error: AppError }
  | { type: 'group-idle'; groupId: UUID; state: GroupQueueState };

const queue: Job[] = [];
const groups = new Map<UUID, GroupQueueState>();
const stateListeners = new Set<() => void>();
const eventListeners = new Set<(e: QueueEvent) => void>();
let running = false;
// Snapshot object for useSyncExternalStore: replaced on every change.
let snapshot: ReadonlyMap<UUID, GroupQueueState> = new Map();

function notifyState() {
  snapshot = new Map([...groups].map(([k, v]) => [k, { ...v }]));
  stateListeners.forEach((l) => l());
}

function emit(e: QueueEvent) {
  eventListeners.forEach((l) => l(e));
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const job = queue.shift() as Job;
      const groupId = job.photo.group_id;
      const state = groups.get(groupId);
      const res = await processPhoto(job.photo, job.file, { skipFaces: job.skipFaces });
      if (state) {
        state.done++;
        if (res.error) state.failed++;
        else state.faces += res.data.faces ?? 0;
      }
      if (res.error) emit({ type: 'photo-failed', groupId, photoId: job.photo.id, error: res.error });
      else emit({ type: 'photo-done', groupId, photoId: job.photo.id, outcome: res.data });

      if (state && !queue.some((j) => j.photo.group_id === groupId)) {
        groups.delete(groupId);
        emit({ type: 'group-idle', groupId, state: { ...state } });
      }
      notifyState();
    }
  } finally {
    running = false;
  }
}

/** Queue one photo for thumbnail + (unless skipFaces) face detection. */
/**
 * Blobs that live only in memory (downloaded imports, unlike a device File,
 * which the browser reads from disk) are kept for at most this many waiting
 * jobs. Past that, the job re-downloads the photo from R2 when its turn comes,
 * so importing a big folder can't fill the phone's memory.
 */
const MAX_HELD_BLOBS = 20;

export function enqueuePhoto(photo: QueuedPhoto, file?: Blob, opts: { skipFaces?: boolean } = {}) {
  if (file && !(file instanceof File)) {
    const held = queue.filter((j) => j.file && !(j.file instanceof File)).length;
    if (held >= MAX_HELD_BLOBS) file = undefined;
  }
  queue.push({ photo, file, skipFaces: !!opts.skipFaces });
  const state = groups.get(photo.group_id) ?? { done: 0, total: 0, failed: 0, faces: 0 };
  state.total++;
  groups.set(photo.group_id, state);
  notifyState();
  void drain();
}

/** True while any photo is waiting or being processed. */
export function isProcessing(): boolean {
  return running || queue.length > 0;
}

export function subscribeQueueState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

export function getQueueSnapshot(): ReadonlyMap<UUID, GroupQueueState> {
  return snapshot;
}

export function subscribeQueueEvents(listener: (e: QueueEvent) => void): () => void {
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

// Closing the tab mid-queue leaves photos 'pending' (recoverable via "Scan now"),
// but the user should know their faces aren't tagged yet.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (isProcessing()) e.preventDefault();
  });
}
