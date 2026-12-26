// src/lib/savePhotos.ts — "Save to gallery": one tap, the most direct way each device has.
//
//  * In the app: straight into the FaceO album, any number of photos.
//  * iPhone/iPad browser: the share sheet, the only way a web page can reach the
//    gallery there ("Save N images"). One sheet per batch of photos.
//  * Android browser and computers: plain downloads. (Android's share sheet has no
//    reliable "save" entry, and Chrome refuses more than 10 files in it.)
//
// Lives outside React, so a save goes on when the photo or selection it started
// from is closed. <SaveStatus> shows it.
import { canSharePhotoFiles, fetchPhotoFiles, shareFiles, triggerBrowserDownload, type DownloadablePhoto } from '@/lib/download';
import { isNativeApp, saveToGallery } from '@/lib/native';
import { toAppError, type AppError } from '@/lib/result';

export type SaveMethod = 'gallery' | 'share' | 'download';

export type SaveState =
  | { step: 'idle' }
  | { step: 'saving'; method: SaveMethod; done: number; total: number }
  /** Files are ready, but the share sheet needs a fresh tap. */
  | { step: 'tap'; files: File[]; left: number; dismissed: boolean }
  | { step: 'saved'; method: SaveMethod; count: number; failed: DownloadablePhoto[]; cancelled: boolean }
  | { step: 'error'; method: SaveMethod; reason: 'permission' | 'in-app-browser' | 'other'; error: AppError | null; photos: DownloadablePhoto[] };

/** Per share sheet: phones run out of memory on more. */
const SHARE_BATCH_FILES = 30;
const SHARE_BATCH_BYTES = 150 * 1024 * 1024;
/** Browsers drop downloads that start at the very same moment. */
const DOWNLOAD_GAP_MS = 300;

const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
// iPads present themselves as Macs, but with a touch screen.
const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);
/** Browsers inside other apps ignore downloads without saying so. */
const isInAppBrowser = !isNativeApp && /FBAN|FBAV|Instagram|Line\/|; wv\)/.test(ua);

/** Phones have a gallery; on a computer it is simply a download. */
export const savesToPhone = isNativeApp || isIOS || isAndroid;

function methodHere(): SaveMethod {
  if (isNativeApp) return 'gallery';
  return isIOS && canSharePhotoFiles() ? 'share' : 'download';
}

// -----------------------------------------------------------------------------
// Store
// -----------------------------------------------------------------------------
let state: SaveState = { step: 'idle' };
let controller: AbortController | null = null;
/** What the 'tap' step continues with. */
let shareJob: { waiting: DownloadablePhoto[]; current: DownloadablePhoto[]; saved: number; failed: DownloadablePhoto[] } | null = null;
const listeners = new Set<() => void>();

function set(next: SaveState) {
  state = next;
  listeners.forEach((l) => l());
}

export const getSaveState = () => state;
export function subscribeSave(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function dismissSave() {
  if (state.step === 'saving') return;
  shareJob = null;
  set({ step: 'idle' });
}

export const cancelSave = () => controller?.abort();

// -----------------------------------------------------------------------------
// Saving
// -----------------------------------------------------------------------------

/** Call straight from the tap: the share sheet depends on it. */
export function savePhotos(photos: DownloadablePhoto[], method: SaveMethod = methodHere()): void {
  if (!photos.length || state.step === 'saving') return;
  if (method === 'download' && isInAppBrowser) {
    set({ step: 'error', method, reason: 'in-app-browser', error: null, photos });
    return;
  }
  const run = new AbortController();
  controller = run;
  if (method === 'gallery') void saveInApp(photos, run.signal);
  else if (method === 'download') void saveAsDownloads(photos, run.signal);
  else {
    shareJob = { waiting: photos, current: [], saved: 0, failed: [] };
    void prepareShare(run.signal);
  }
}

function finish(method: SaveMethod, photos: DownloadablePhoto[], count: number, failed: DownloadablePhoto[], error: AppError | null, cancelled = false) {
  controller = null;
  shareJob = null;
  if (count > 0) set({ step: 'saved', method, count, failed: cancelled ? [] : failed, cancelled });
  else if (cancelled) set({ step: 'idle' });
  else set({ step: 'error', method, reason: error?.code === 'accessDenied' ? 'permission' : 'other', error, photos });
}

async function saveInApp(photos: DownloadablePhoto[], signal: AbortSignal) {
  set({ step: 'saving', method: 'gallery', done: 0, total: photos.length });
  const { saved, failed, error } = await saveToGallery(photos, {
    signal,
    onProgress: (done) => set({ step: 'saving', method: 'gallery', done, total: photos.length }),
  });
  finish('gallery', photos, saved, failed, error, signal.aborted);
}

async function saveAsDownloads(photos: DownloadablePhoto[], signal: AbortSignal) {
  set({ step: 'saving', method: 'download', done: 0, total: photos.length });
  let started: Promise<void> = Promise.resolve();
  let count = 0;
  const { failed, error } = await fetchPhotoFiles(photos, signal, (file) => {
    started = started.then(async () => {
      if (signal.aborted) return;
      triggerBrowserDownload(file, file.name);
      count++;
      set({ step: 'saving', method: 'download', done: count, total: photos.length });
      if (photos.length > 1) await new Promise((r) => setTimeout(r, DOWNLOAD_GAP_MS));
    });
    return started; // wait with the next fetch, so files don't pile up in memory
  });
  await started;
  finish('download', photos, count, failed, error, signal.aborted);
}

async function prepareShare(signal: AbortSignal) {
  const job = shareJob;
  if (!job) return;
  let bytes = 0;
  const batch: DownloadablePhoto[] = [];
  for (const photo of job.waiting) {
    bytes += Number(photo.size_bytes) || 0;
    if (batch.length && (batch.length >= SHARE_BATCH_FILES || bytes > SHARE_BATCH_BYTES)) break;
    batch.push(photo);
  }
  job.current = batch;
  job.waiting = job.waiting.slice(batch.length);

  let done = 0;
  const slots: Array<File | undefined> = [];
  set({ step: 'saving', method: 'share', done, total: batch.length });
  const { failed, error } = await fetchPhotoFiles(batch, signal, (file, i) => {
    slots[i] = file;
    set({ step: 'saving', method: 'share', done: ++done, total: batch.length });
  });
  if (signal.aborted) return finish('share', [], job.saved, [], null, true);
  const files = slots.filter((f): f is File => !!f);
  job.failed.push(...failed);
  if (!files.length) {
    // The connection is gone: the photos still waiting would fail the same way.
    const rest = [...job.failed, ...job.waiting];
    return finish('share', rest, job.saved, rest, error);
  }
  set({ step: 'tap', files, left: job.waiting.length, dismissed: false });
  // Usually the first tap still counts; if the download took too long, the button in 'tap' does it.
  if (navigator.userActivation?.isActive !== false) await openShareSheet(true);
}

/** From the button of the 'tap' step (or right after a quick download). */
export async function openShareSheet(automatic = false): Promise<void> {
  const job = shareJob;
  if (!job || state.step !== 'tap') return;
  const { files } = state;
  try {
    const shared = await shareFiles(files);
    if (shareJob !== job) return; // closed meanwhile
    if (!shared) return set({ step: 'tap', files, left: job.waiting.length, dismissed: true });
  } catch (err) {
    if (shareJob !== job) return;
    if (automatic && (err as DOMException)?.name === 'NotAllowedError') return; // needs its own tap
    // No sheet here after all: offer a regular download.
    const rest = [...job.failed, ...job.current.filter((p) => !job.failed.includes(p)), ...job.waiting];
    return finish('share', rest, 0, [], toAppError(err));
  }
  job.saved += files.length;
  if (!job.waiting.length) return finish('share', [], job.saved, job.failed, null);
  controller = new AbortController();
  await prepareShare(controller.signal);
}
