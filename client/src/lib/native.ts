// src/lib/native.ts — everything that differs inside the Capacitor app
// (Android/iOS). On the web every export here is inert or unused.
//
//  * saveToGallery: photos go straight into a "FaceO" album in the phone's
//    gallery. The WebView can't download files (<a download> / blob URLs do
//    nothing) and has no share sheet, so the web paths don't work in the app.
//  * Back button: Android's hardware/gesture back closes the top-most overlay
//    (dialog, viewer, selection, drawer) before leaving the page or the app.

import { Capacitor } from '@capacitor/core';
import { attempt, toAppError, type AppError, type Result } from '@/lib/result';
import { r2PublicUrl } from '@/lib/supabaseClient';
import type { DownloadablePhoto } from '@/lib/download';

export const isNativeApp = Capacitor.isNativePlatform();

// -----------------------------------------------------------------------------
// Save to gallery
// -----------------------------------------------------------------------------
const ALBUM_NAME = 'FaceO';
/** Downloads + gallery writes in parallel; the native side does the heavy lifting. */
const SAVE_CONCURRENCY = 3;

let albumId: Promise<string | undefined> | null = null;

/** The app's own album (created once). iOS needs none: the camera roll is used. */
function ensureAlbum(): Promise<string | undefined> {
  if (Capacitor.getPlatform() !== 'android') return Promise.resolve(undefined);
  albumId ??= (async () => {
    const { Media } = await import('@capacitor-community/media');
    const find = async () => (await Media.getAlbums()).albums.find((a) => a.name === ALBUM_NAME)?.identifier;
    const existing = await find();
    if (existing) return existing;
    await Media.createAlbum({ name: ALBUM_NAME });
    const created = await find();
    if (!created) throw new Error('Could not create the FaceO album');
    return created;
  })().catch((err) => {
    albumId = null; // retry next time
    throw err;
  });
  return albumId;
}

/**
 * Save originals into the phone's gallery. Never throws: photos that failed are
 * returned, with the first error (code 'accessDenied' = no permission).
 */
export async function saveToGallery(
  photos: DownloadablePhoto[],
  opts: { onProgress?: (done: number) => void; signal?: AbortSignal } = {},
): Promise<{ saved: number; failed: DownloadablePhoto[]; error: AppError | null }> {
  let saved = 0;
  let next = 0;
  let error: AppError | null = null;
  const failed: DownloadablePhoto[] = [];
  try {
    const { Media } = await import('@capacitor-community/media');
    const album = await ensureAlbum();
    const worker = async () => {
      // Without permission every photo would fail (and might ask again).
      while (next < photos.length && !opts.signal?.aborted && error?.code !== 'accessDenied') {
        const photo = photos[next++];
        const url = r2PublicUrl(photo.storage_key);
        try {
          if (!url) throw new Error('Photo has no storage key');
          await Media.savePhoto({
            path: url,
            albumIdentifier: album,
            fileName: `FaceO_${(photo.taken_at ?? photo.created_at).slice(0, 10)}_${photo.id.slice(0, 8)}`,
          });
          saved++;
          opts.onProgress?.(saved);
        } catch (err) {
          if (import.meta.env.DEV) console.warn('[gallery] save failed', err);
          failed.push(photo);
          const appError = toAppError(err);
          if (!error || appError.code === 'accessDenied') error = appError;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SAVE_CONCURRENCY, photos.length) }, worker));
  } catch (err) {
    error = toAppError(err, 'Could not save to the gallery');
  }
  return { saved, failed: [...failed, ...photos.slice(next)], error };
}

/** Save one generated image (data: URL, e.g. a QR code) to the gallery. */
export function saveImageToGallery(dataUrl: string, fileName: string): Promise<Result<true>> {
  return attempt(async () => {
    const { Media } = await import('@capacitor-community/media');
    await Media.savePhoto({ path: dataUrl, albumIdentifier: await ensureAlbum(), fileName });
    return true as const;
  }, 'Could not save to the gallery');
}

// -----------------------------------------------------------------------------
// Back button
// -----------------------------------------------------------------------------
type BackHandler = () => void;
const backStack: BackHandler[] = [];

/** Register an overlay; the newest one closes first. Returns the unregister function. */
export function pushBackHandler(handler: BackHandler): () => void {
  backStack.push(handler);
  return () => {
    const i = backStack.lastIndexOf(handler);
    if (i !== -1) backStack.splice(i, 1);
  };
}

/** Wire Android's back button once, at startup. */
export async function initNativeBackButton() {
  if (Capacitor.getPlatform() !== 'android') return;
  const { App } = await import('@capacitor/app');
  await App.addListener('backButton', ({ canGoBack }) => {
    const top = backStack[backStack.length - 1];
    if (top) top();
    else if (canGoBack) window.history.back();
    else void App.minimizeApp(); // like other Android apps: leave it running in the background
  });
}
