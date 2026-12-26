// src/lib/uploadQueue.ts — the app-wide photo upload queue.
//
// Lives outside React: closing the upload dialog or moving to another page does
// not stop it. Everything is mirrored to IndexedDB (lib/uploadStore.ts), so a
// closed page or a crash resumes where it stopped.
//
// Why nothing is lost or uploaded twice:
//   * the R2 key is saved as soon as the bytes are up; a retry then only
//     repeats the database insert
//   * photos.storage_key is unique, so repeating an insert whose answer was
//     lost fails with 23505 and we find the photo that was already saved
//   * finished photos leave a record (name + size + date), so picking the same
//     files again skips them, after checking the photo still exists

import { Group as GroupApi, Photo as PhotoApi } from '@/api/entities';
import { downloadDriveFile, type DriveImage } from '@/lib/googleDrive';
import { toAppError, unwrap, type AppError } from '@/lib/result';
import { prepareImage, presignPhoto, putToR2, uploadThumbnail, validateImage, type UploadSource } from '@/lib/storage';
import { withTimeout } from '@/lib/timeout';
import { uploadStore } from '@/lib/uploadStore';
import type { UUID } from '@/types';

const CONCURRENCY = 4;
/** Thumbnails go up beside the photos, so they never hold a photo's place. */
const THUMB_CONCURRENCY = 3;
/** Tries per photo before it is shown as failed. Lost connections don't count. */
const MAX_ATTEMPTS = 6;
const MAX_BACKOFF_MS = 30_000;
/** Records (and leftover bytes) older than this are dropped. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const NOTIFY_MS = 150;
/** Upload speed is measured over this window. */
const SPEED_WINDOW_MS = 30_000;
const SPEED_MIN_MS = 3_000;

export type UploadStage = 'queued' | 'uploading' | 'saving' | 'done' | 'error';

/** Plain data only: stored as is in IndexedDB. */
export interface UploadItem {
  id: string;
  /** Photos added together (or while others were still going) count as one upload. */
  batchId: string;
  userId: UUID;
  groupId: UUID;
  name: string;
  type: string;
  size: number;
  /** Recognises the same file when it is picked again. */
  fingerprint: string;
  sourceRef?: string;
  drive?: DriveImage;
  stage: UploadStage;
  /** Progress, as a share of `size` (the file that travels is the smaller, compressed one). */
  sent: number;
  /** Size of the file in R2, once it is there. */
  uploadSize?: number;
  attempts: number;
  /** Not before this time (waiting between tries). */
  retryAt?: number;
  /** R2 key, once the bytes are there. */
  key?: string;
  /** Key of an earlier upload of the same file: skip this one if that photo still exists. */
  sameAsKey?: string;
  /** It was already in the event, so nothing was uploaded. */
  skipped?: boolean;
  error?: AppError;
  /** The bytes are gone (page closed before they were stored): the file must be picked again. */
  needsFile?: boolean;
  /** Trying again can't help (wrong type, too large, no permission). */
  permanent?: boolean;
  /** The bytes are safe on this device, so closing the page is fine. */
  stored?: boolean;
  /** The browser tab that uploads it. */
  owner: string;
  addedAt: number;
}

export interface UploadSnapshot {
  items: readonly UploadItem[];
  /** Being worked on now, including saved photos whose thumbnail is still going up. */
  activeIds: ReadonlySet<string>;
  /** No connection: waiting, and continuing on its own. */
  offline: boolean;
  /** null until there is enough to measure. */
  bytesPerSecond: number | null;
}

// -----------------------------------------------------------------------------
// State
// -----------------------------------------------------------------------------
const TAB_ID = crypto.randomUUID();
const tabLock = (tab: string) => `faceo-upload-tab-${tab}`;

let userId: UUID | null = null;
/** Insertion order = upload order. */
let items = new Map<string, UploadItem>();
/** `${groupId}|${fingerprint}` -> key of a finished upload. */
let finished = new Map<string, string>();
const files = new Map<string, File>();
const active = new Map<string, AbortController>();
/** Thumbnails waiting or going up, by item id. */
const thumbs = new Map<string, { photoId: UUID; blob: Blob; controller: AbortController; started: boolean }>();

/** Consecutive "no answer" failures; > 0 means one photo at a time probes the connection. */
let outage = 0;
let resumeAt = 0;
let lastContactAt = 0;
let pumpTimer: ReturnType<typeof setTimeout> | null = null;

let sentTotal = 0;
let samples: Array<{ at: number; sent: number }> = [];

const listeners = new Set<() => void>();
let snapshot: UploadSnapshot = { items: [], activeIds: new Set(), offline: false, bytesPerSecond: null };
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

export const isPending = (i: UploadItem) => i.stage !== 'done' && i.stage !== 'error';

function speed(now: number): number | null {
  samples = samples.filter((s) => now - s.at <= SPEED_WINDOW_MS);
  const first = samples[0];
  if (!first || now - first.at < SPEED_MIN_MS || sentTotal <= first.sent) return null;
  return ((sentTotal - first.sent) / (now - first.at)) * 1000;
}

function notify() {
  notifyTimer ??= setTimeout(() => {
    notifyTimer = null;
    const now = Date.now();
    if (active.size) {
      if (!samples.length || now - samples[samples.length - 1].at >= 500) samples.push({ at: now, sent: sentTotal });
    } else samples = [];
    snapshot = {
      items: [...items.values()],
      activeIds: new Set([...active.keys(), ...thumbs.keys()]),
      offline: outage > 0 || !navigator.onLine,
      bytesPerSecond: speed(now),
    };
    listeners.forEach((l) => l());
  }, NOTIFY_MS);
}

export function subscribeUploads(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const getUploads = () => snapshot;

/** Update an item (new object, so React sees it). No-op once it was removed. */
function patch(id: string, change: Partial<UploadItem>): UploadItem | null {
  const current = items.get(id);
  if (!current) return null;
  const next = { ...current, ...change };
  items.set(id, next);
  notify();
  return next;
}

/** Storage may be unavailable (private mode): uploading still works, resuming doesn't. */
const quietly = (work: Promise<unknown>) =>
  work.catch((err) => {
    if (import.meta.env.DEV) console.warn('[upload] local storage failed', err);
  });

const save = (item: UploadItem | null) => (item ? quietly(uploadStore.putItems([item])) : Promise.resolve());

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------
const isNetwork = (err: AppError) =>
  err.code === 'NETWORK' || err.code === 'FUNCTION_UNREACHABLE' || /failed to fetch|networkerror|load failed|network request failed/i.test(err.message);

/** Rejected for what the photo or the user is; everything else is worth another try. */
const isPermanent = (err: AppError) => /^(400|403|404|413|415|42501|23514|P0001|P0002|22\w{3}|INVALID)$/.test(err.code ?? '');

// -----------------------------------------------------------------------------
// One photo
// -----------------------------------------------------------------------------
/** The server answered: the connection works. */
function contact() {
  lastContactAt = Date.now();
  if (outage === 0) return;
  outage = 0;
  resumeAt = 0;
  for (const i of items.values()) if (i.retryAt) patch(i.id, { retryAt: undefined });
  pump();
}

async function bytesOf(item: UploadItem, signal: AbortSignal): Promise<Blob> {
  if (item.drive) {
    const blob = await downloadDriveFile(item.drive, signal);
    if (blob.size !== item.size) throw new Error(`${item.name}: the file changed while uploading`);
    return blob;
  }
  // The copy on disk is preferred: the picked file can become unreadable later (moved, phone cleaned up).
  // (`stored` can change while this upload waits, so look at the live item.)
  const stored = items.get(item.id)?.stored ? await uploadStore.getBlob(item.id).catch(() => undefined) : undefined;
  const blob = stored ?? files.get(item.id);
  if (!blob || blob.size !== item.size) throw Object.assign(new Error('Choose this photo again to finish uploading it'), { code: 'NEEDS_FILE' });
  try {
    await blob.slice(0, 1).arrayBuffer(); // fails here, clearly, rather than as a network error in the PUT
  } catch {
    throw Object.assign(new Error('Choose this photo again to finish uploading it'), { code: 'NEEDS_FILE' });
  }
  return blob;
}

async function uploadOne(item: UploadItem, signal: AbortSignal): Promise<void> {
  const finish = async (key: string | undefined, skipped = false) => {
    files.delete(item.id);
    if (key) finished.set(`${item.groupId}|${item.fingerprint}`, key);
    const current = items.get(item.id);
    if (current) sentTotal += skipped ? 0 : Math.max(0, item.size - current.sent);
    await save(patch(item.id, { stage: 'done', sent: item.size, key, skipped, error: undefined, retryAt: undefined }));
    await quietly(uploadStore.deleteBlob(item.id));
  };

  if (item.sameAsKey && !item.key) {
    const before = unwrap(await withTimeout(PhotoApi.findByKey(item.sameAsKey)));
    contact();
    if (before) return finish(item.sameAsKey, true);
    patch(item.id, { sameAsKey: undefined }); // it was deleted since: upload it again
  }

  const file = await bytesOf(item, signal);
  // Already uploaded (resumed at the insert): only its size and thumbnail are needed.
  const { width, height, thumb, upload } = await prepareImage(file, { compress: !item.key });
  if (signal.aborted) throw Object.assign(new Error('Upload cancelled'), { code: 'ABORTED' });

  let key = item.key;
  const uploadSize = item.key ? (item.uploadSize ?? item.size) : upload.size;
  if (!key) {
    const target = await presignPhoto(item.groupId, item.type, uploadSize);
    contact();
    await putToR2(
      target,
      upload,
      (sent) => {
        const before = items.get(item.id)?.sent ?? 0;
        const now = Math.min(1, sent / uploadSize) * item.size;
        sentTotal += Math.max(0, now - before);
        patch(item.id, { sent: now });
      },
      signal,
    );
    contact();
    key = target.key;
    // On disk before the insert: from here on, a restart must not upload the bytes again.
    await save(patch(item.id, { key, uploadSize, stage: 'saving', sent: item.size }));
  } else {
    patch(item.id, { stage: 'saving', sent: item.size });
  }

  if (signal.aborted) throw Object.assign(new Error('Upload cancelled'), { code: 'ABORTED' });
  const created = await withTimeout(
    PhotoApi.create({
      group_id: item.groupId,
      storage_key: key,
      mime_type: item.type,
      size_bytes: uploadSize,
      width,
      height,
      ...(item.sourceRef ? { source_ref: item.sourceRef } : {}),
    }),
  );
  let photo = created.data;
  if (created.error) {
    if (created.error.code !== '23505') throw created.error;
    // Already there: our own insert whose answer was lost, or (Drive) someone imported the same file.
    photo = unwrap(await withTimeout(PhotoApi.findByKey(key)));
    if (!photo && !item.sourceRef) throw created.error;
  }
  contact();
  await finish(photo ? key : undefined, !photo);

  // Optional: without it the face worker makes the thumbnail a little later.
  if (photo && !photo.thumb_key && thumb && !signal.aborted) {
    thumbs.set(item.id, { photoId: photo.id, blob: thumb, controller: new AbortController(), started: false });
    pumpThumbs();
  }
}

function pumpThumbs() {
  let running = [...thumbs.values()].filter((j) => j.started).length;
  for (const [id, job] of thumbs) {
    if (running >= THUMB_CONCURRENCY) return;
    if (job.started) continue;
    job.started = true;
    running++;
    void uploadThumbnail(job.photoId, job.blob, job.controller.signal)
      .catch((err) => {
        if (import.meta.env.DEV) console.warn('[upload] thumbnail failed', err);
      })
      .finally(() => {
        if (thumbs.get(id) === job) thumbs.delete(id);
        notify();
        pumpThumbs();
      });
  }
}

async function run(item: UploadItem) {
  const controller = new AbortController();
  active.set(item.id, controller);
  const startedAt = Date.now();
  patch(item.id, { stage: item.key ? 'saving' : 'uploading', sent: item.key ? item.size : 0, retryAt: undefined, error: undefined });
  try {
    await uploadOne(item, controller.signal);
  } catch (raw) {
    const current = items.get(item.id);
    // Removed (cancelled), or put back in the queue by a sign-out.
    if (current && !controller.signal.aborted && current.stage !== 'done') handleFailure(current, toAppError(raw, 'Upload failed'), startedAt);
  } finally {
    if (active.get(item.id) === controller) active.delete(item.id);
    notify();
    pump();
  }
}

function handleFailure(item: UploadItem, error: AppError, startedAt: number) {
  const { message, code } = error; // the original error object can't be stored
  const plain: AppError = { message, code };
  const sent = item.key ? item.size : 0;

  if (code === 'NEEDS_FILE') {
    void save(patch(item.id, { stage: 'error', needsFile: true, error: plain, sent }));
    return;
  }
  if (isNetwork(plain) && (!navigator.onLine || lastContactAt < startedAt)) {
    // Nothing got through since this try began: it's the connection. Keep the
    // photo in the queue, however long it takes, and probe with one at a time.
    outage++;
    resumeAt = Date.now() + Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(outage, 5));
    patch(item.id, { stage: 'queued', sent });
    return;
  }
  const attempts = item.attempts + 1;
  const permanent = isPermanent(plain);
  if (permanent || attempts >= MAX_ATTEMPTS) {
    void save(patch(item.id, { stage: 'error', attempts, permanent, error: plain, sent }));
    return;
  }
  const wait = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (attempts - 1)) * (0.75 + Math.random() * 0.5);
  patch(item.id, { stage: 'queued', attempts, sent, retryAt: Date.now() + wait });
}

// -----------------------------------------------------------------------------
// Scheduler
// -----------------------------------------------------------------------------
function pump() {
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpTimer = null;
  updateWakeLock();
  if (!userId || !navigator.onLine) return; // the 'online' event calls again

  const now = Date.now();
  let nextAt = Infinity;
  if (now < resumeAt) nextAt = resumeAt;
  else {
    const limit = outage > 0 ? 1 : CONCURRENCY;
    for (const item of items.values()) {
      if (active.size >= limit) return; // a finishing upload calls again
      if (item.stage !== 'queued' || active.has(item.id)) continue;
      if (item.retryAt && item.retryAt > now) nextAt = Math.min(nextAt, item.retryAt);
      else void run(item);
    }
  }
  if (nextAt < Infinity) pumpTimer = setTimeout(pump, Math.max(50, nextAt - now));
}

const hasPending = () => [...items.values()].some(isPending);

/** Phones suspend the page when the screen turns off: keep it on while uploading. */
let wakeLock: Promise<WakeLockSentinel | null> | null = null;
function updateWakeLock() {
  const wanted = document.visibilityState === 'visible' && hasPending();
  if (wanted && !wakeLock && 'wakeLock' in navigator) {
    const request = navigator.wakeLock.request('screen').catch(() => null);
    wakeLock = request;
    void request.then((lock) => {
      if (!lock) return; // refused (battery saver): don't ask again and again
      lock.addEventListener('release', () => {
        if (wakeLock === request) wakeLock = null;
      });
    });
  } else if (!wanted && wakeLock) {
    void wakeLock.then((lock) => lock?.release());
    wakeLock = null;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    resumeAt = 0;
    notify();
    pump();
  });
  window.addEventListener('offline', notify);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeAt = 0;
    pump();
  });
  // Only warn when leaving would really lose something: bytes not stored on the device yet.
  window.addEventListener('beforeunload', (e) => {
    if ([...items.values()].some((i) => isPending(i) && !i.stored && !i.drive && !i.key)) e.preventDefault();
  });
  // Held for as long as this tab lives; tells other tabs that its uploads are taken care of.
  void navigator.locks?.request(tabLock(TAB_ID), () => new Promise(() => {}));
}

// -----------------------------------------------------------------------------
// Resume
// -----------------------------------------------------------------------------
async function liveTabs(): Promise<Set<string>> {
  if (!navigator.locks) return new Set();
  const { held } = await navigator.locks.query();
  return new Set((held ?? []).map((l) => l.name ?? ''));
}

/** Take over unfinished uploads whose tab is gone. */
async function adopt(uid: UUID) {
  const all = await uploadStore.listItems(uid);
  if (userId !== uid) return;
  const old = all.filter((i) => Date.now() - i.addedAt > KEEP_MS);
  void quietly(uploadStore.remove(old.map((i) => i.id)));
  const rows = all.filter((i) => !old.includes(i)).sort((a, b) => a.addedAt - b.addedAt);
  for (const i of rows) if (i.stage === 'done' && i.key) finished.set(`${i.groupId}|${i.fingerprint}`, i.key);

  const live = await liveTabs();
  const blobs = await uploadStore.blobIds();
  if (userId !== uid) return;
  // Bytes left behind when the page closed right after a photo was saved.
  for (const i of rows) if (i.stage === 'done' && blobs.has(i.id)) void quietly(uploadStore.deleteBlob(i.id));
  const orphaned = rows.filter((i) => !items.has(i.id) && !live.has(tabLock(i.owner)));
  const unfinishedBatches = new Set(orphaned.filter((i) => i.stage !== 'done').map((i) => i.batchId));
  const taken = orphaned
    .filter((i) => unfinishedBatches.has(i.batchId))
    .map((i): UploadItem => {
      if (i.stage === 'done') return { ...i, owner: TAB_ID };
      const base = { ...i, owner: TAB_ID, attempts: 0, retryAt: undefined, sent: i.key ? i.size : 0, stored: blobs.has(i.id) };
      if (i.permanent) return base;
      if (!base.stored && !i.drive) {
        return { ...base, stage: 'error', needsFile: true, error: { message: 'Choose this photo again to finish uploading it', code: 'NEEDS_FILE' } };
      }
      return { ...base, stage: 'queued', needsFile: undefined, error: undefined };
    });
  // Older uploads first, then whatever was added while this was loading.
  items = new Map([...taken.map((i) => [i.id, i] as const), ...items]);
  await quietly(uploadStore.putItems(taken));
}

/** Call with the signed-in user (null for guests and signed-out). Resumes that user's uploads. */
export function setUploadUser(next: UUID | null) {
  if (next === userId) return;
  active.forEach((c) => c.abort());
  active.clear();
  thumbs.forEach((j) => j.controller.abort());
  thumbs.clear();
  files.clear();
  items = new Map();
  finished = new Map();
  outage = 0;
  resumeAt = 0;
  userId = next;
  notify();
  if (!next) return pump();
  const work = () => adopt(next);
  void quietly(Promise.resolve(navigator.locks ? navigator.locks.request('faceo-upload-adopt', work) : work())).then(() => {
    notify();
    pump();
  });
}

// -----------------------------------------------------------------------------
// Commands
// -----------------------------------------------------------------------------
/** Copy the photos to disk, one by one, while they upload. */
async function persist(added: UploadItem[]) {
  // All the records first: after a crash we at least know what was missing.
  await quietly(uploadStore.putItems(added.map((i) => items.get(i.id) ?? i)));
  await quietly(uploadStore.remove(added.filter((i) => !items.has(i.id)).map((i) => i.id)));
  for (const { id } of added) {
    const item = items.get(id);
    const file = files.get(id);
    if (!item || !file || item.stage === 'done' || item.permanent) continue;
    try {
      await uploadStore.putBlob(id, file);
    } catch (err) {
      if (import.meta.env.DEV) console.warn('[upload] not enough room to keep the photos', err);
      return; // no room (or no storage): they still upload, but need this page open
    }
    const now = items.get(id);
    if (!now || now.stage === 'done') await quietly(uploadStore.deleteBlob(id));
    else {
      await save(patch(id, { stored: true }));
      files.delete(id); // the disk copy takes over
    }
  }
}

/**
 * Add photos to a group's upload. Files already waiting are not added twice;
 * failed ones that are picked again are retried with the new file.
 * Resolves with how many were left out as repeats, so the UI can say so.
 */
export async function addUploads(groupId: UUID, sources: UploadSource[]): Promise<number> {
  if (!userId || !sources.length) return 0;
  const uid = userId;
  const inGroup = () => [...items.values()].filter((i) => i.groupId === groupId);

  // Plan photo cap: refuse the overflow before sending any bytes. The database
  // enforces it regardless (photos_enforce_limit); this only fails early.
  const usage = navigator.onLine ? await withTimeout(GroupApi.planUsage(groupId), 8000).catch(() => null) : null;
  if (userId !== uid) return 0;
  let repeats = 0;
  let room = usage?.data?.max_photos != null ? usage.data.max_photos - usage.data.photo_count - inGroup().filter(isPending).length : Infinity;

  // A finished upload leaves the list when a new one starts.
  if (!inGroup().some((i) => i.stage !== 'done')) inGroup().forEach((i) => items.delete(i.id));
  const known = new Map(inGroup().map((i) => [i.fingerprint, i]));
  const batchId = inGroup()[0]?.batchId ?? crypto.randomUUID();
  const changed: UploadItem[] = [];

  sources.forEach((src, n) => {
    const fingerprint = src.sourceRef ?? `${src.name}|${src.size}|${src.lastModified}`;
    const before = known.get(fingerprint);
    if (before) {
      const current = items.get(before.id);
      if (current?.stage === 'error' && !current.permanent) {
        if (src.file) files.set(current.id, src.file);
        changed.push(patch(current.id, { stage: 'queued', attempts: 0, needsFile: undefined, error: undefined, stored: false })!);
      } else repeats++;
      return;
    }
    const problem = validateImage(src) ?? (room-- > 0 ? null : 'This group has reached its photo limit');
    const item: UploadItem = {
      id: crypto.randomUUID(),
      batchId,
      userId: uid,
      groupId,
      name: src.name,
      type: src.type,
      size: src.size,
      fingerprint,
      sourceRef: src.sourceRef,
      drive: src.drive,
      stage: problem ? 'error' : 'queued',
      permanent: !!problem,
      error: problem ? { message: problem, code: 'INVALID' } : undefined,
      sameAsKey: finished.get(`${groupId}|${fingerprint}`),
      sent: 0,
      attempts: 0,
      owner: TAB_ID,
      addedAt: Date.now() + n / 1000, // keeps the picked order after a reload
    };
    if (src.file) files.set(item.id, src.file);
    items.set(item.id, item);
    known.set(fingerprint, item);
    changed.push(item);
  });
  notify();
  pump();
  void persist(changed);
  return repeats;
}

/** Try the failed photos again (the ones another try can help). */
export function retryFailedUploads(groupId: UUID) {
  resumeAt = 0;
  for (const i of items.values()) {
    if (i.groupId === groupId && i.stage === 'error' && !i.permanent && !i.needsFile) {
      void save(patch(i.id, { stage: 'queued', attempts: 0, retryAt: undefined, error: undefined }));
    }
  }
  pump();
}

function discard(which: (i: UploadItem) => boolean) {
  const dropped = [...items.values()].filter(which);
  const ids = dropped.map((i) => i.id);
  // Bytes already up: the photo may be saved, or be saved this very moment.
  // Remember it, so picking the file again looks for that photo first
  // (`sameAsKey`) instead of adding it twice.
  const maybeSaved = dropped.filter((i) => i.key);
  for (const i of maybeSaved) finished.set(`${i.groupId}|${i.fingerprint}`, i.key!);
  for (const id of ids) {
    items.delete(id); // first, so the aborted upload finds nothing to update
    active.get(id)?.abort();
    active.delete(id);
    files.delete(id);
  }
  notify();
  void quietly(
    uploadStore
      .remove(ids)
      .then(() => uploadStore.putItems(maybeSaved.map((i) => ({ ...i, stage: 'done', error: undefined, retryAt: undefined, stored: false })))),
  );
  pump();
}

/** Stop: photos already uploaded stay, the rest are dropped. */
export const cancelUploads = (groupId: UUID) => discard((i) => i.groupId === groupId && isPending(i));

/** Give up on the failed photos. */
export const dismissFailedUploads = (groupId: UUID) => discard((i) => i.groupId === groupId && i.stage === 'error');
