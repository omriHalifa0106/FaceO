// src/lib/storage.ts — direct browser -> Cloudflare R2 uploads: one photo, one try.
//
// Flow per photo (driven by lib/uploadQueue.ts, which adds the queue, retries
// and resuming):
//   1. r2-presign edge function returns { key, uploadUrl } (auth + membership checked there)
//   2. compress in the browser (same resolution, JPEG quality 0.9) and PUT
//      straight to R2
//   3. insert the photos row in Supabase (key + metadata only)
//   4. PUT a small thumbnail made here, so the grid is light right away
//      (the face worker makes one later for photos that lack it)

import { supabase } from '@/lib/supabaseClient';
import { attempt, type Result } from '@/lib/result';
import { networkError, withTimeout } from '@/lib/timeout';
import { readExif, withExif } from '@/lib/jpeg';
import { User as UserApi, functionError } from '@/api/entities';
import type { DriveImage } from '@/lib/googleDrive';
import type { Profile, UUID } from '@/types';

export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
/** Same as the worker's thumbnails (worker/faceo_worker/pipeline.py). */
const THUMB_MAX_SIDE = 480;
const THUMB_QUALITY = 0.8;
const PHOTO_QUALITY = 0.9;
/** Compressed photos above this share of the original size aren't used: quality lost for nothing. */
const WORTH_COMPRESSING = 0.9;
const AVATAR_SIDE = 512;
/** A PUT with no progress for this long is dead (common after a network switch). */
const STALL_MS = 90_000;

interface PresignedUpload {
  key: string;
  uploadUrl: string;
  publicUrl: string;
  headers: Record<string, string>;
}

/** One photo to upload: a file from the device, or an image in a shared Drive folder. */
export interface UploadSource {
  name: string;
  type: string;
  size: number;
  /** 0 when unknown (Drive). */
  lastModified: number;
  file?: File;
  /** Downloaded only when its upload starts. */
  drive?: DriveImage;
  /** Stored on the photo row, e.g. 'drive:<fileId>'; unique per group. */
  sourceRef?: string;
}

export const fileSource = (file: File): UploadSource => ({
  name: file.name,
  type: file.type,
  size: file.size,
  lastModified: file.lastModified,
  file,
});

// -----------------------------------------------------------------------------
// Validation & thumbnail
// -----------------------------------------------------------------------------
export function validateImage(file: Pick<File, 'name' | 'type' | 'size'>, maxBytes = MAX_PHOTO_BYTES): string | null {
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return `${file.name}: only JPEG, PNG or WebP images are supported`;
  }
  if (file.size === 0) return `${file.name}: the file is empty`;
  if (file.size > maxBytes) return `${file.name}: larger than ${Math.round(maxBytes / 1048576)} MB`;
  return null;
}

export interface PreparedImage {
  width: number | null;
  height: number | null;
  thumb: Blob | null;
  /** What to upload: the compressed photo, or the file itself when compressing isn't worth it. */
  upload: Blob;
}

const toJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));

/** The image on a canvas, at most maxSide long. Null if this device can't make one that large. */
function draw(bitmap: ImageBitmap, maxSide = Infinity): HTMLCanvasElement | null {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#fff'; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Over the size limit (iPhones, very large photos) a canvas stays blank without any error.
  if (ctx.getImageData(canvas.width - 1, canvas.height - 1, 1, 1).data[3] !== 255) return null;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Free the pixels now: phones keep them until garbage collection otherwise. */
function release(canvas: HTMLCanvasElement | null) {
  if (canvas) canvas.width = canvas.height = 0;
}

/**
 * Same resolution, quality 0.9, with its EXIF (date taken). Null when it
 * wouldn't be clearly smaller, or for PNG/WebP (JPEG would lose transparency).
 */
async function compress(file: Blob, bitmap: ImageBitmap): Promise<Blob | null> {
  if (file.type !== 'image/jpeg') return null;
  const canvas = draw(bitmap);
  try {
    const jpeg = canvas && (await toJpeg(canvas, PHOTO_QUALITY));
    if (!jpeg || jpeg.size > file.size * WORTH_COMPRESSING) return null;
    const exif = await readExif(file);
    return exif ? await withExif(jpeg, exif) : jpeg;
  } finally {
    release(canvas);
  }
}

/** Decoding and compressing a 12 MP photo takes ~100 MB: one at a time, or phones run out of memory. */
let decodeQueue: Promise<unknown> = Promise.resolve();

/** Compressed photo, size and grid thumbnail. Never throws: a photo we can't decode uploads as is. */
export function prepareImage(file: Blob, opts: { compress: boolean }): Promise<PreparedImage> {
  const job = decodeQueue.then(async (): Promise<PreparedImage> => {
    const result: PreparedImage = { width: null, height: null, thumb: null, upload: file };
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file); // applies EXIF rotation
      result.width = bitmap.width;
      result.height = bitmap.height;
      const small = draw(bitmap, THUMB_MAX_SIDE);
      result.thumb = small && (await toJpeg(small, THUMB_QUALITY));
      release(small);
      if (opts.compress) result.upload = (await compress(file, bitmap)) ?? file;
    } catch {
      // Keep what we have; the original is always a valid upload.
    } finally {
      bitmap?.close();
    }
    return result;
  });
  decodeQueue = job;
  return job;
}

// -----------------------------------------------------------------------------
// Edge function + R2
// -----------------------------------------------------------------------------
async function presign(body: Record<string, unknown>): Promise<PresignedUpload[]> {
  const { data, error } = await withTimeout(supabase.functions.invoke('r2-presign', { body: { action: 'upload', ...body } }));
  if (error) throw await functionError(error);
  if (!data?.uploads) throw new Error('Upload service returned an unexpected response');
  return data.uploads as PresignedUpload[];
}

/** One link per photo, right before it is used: links expire after 10 minutes. */
export async function presignPhoto(groupId: UUID, contentType: string, size: number): Promise<PresignedUpload> {
  const [target] = await presign({ purpose: 'photo', groupId, files: [{ contentType, size }] });
  return target;
}

export function putToR2(
  target: PresignedUpload,
  file: Blob,
  onSent: (bytes: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', target.uploadUrl);
    for (const [k, v] of Object.entries(target.headers)) xhr.setRequestHeader(k, v);
    let stall: ReturnType<typeof setTimeout>;
    const abort = () => xhr.abort();
    const settle = (error?: Error) => {
      clearTimeout(stall);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const alive = () => {
      clearTimeout(stall);
      stall = setTimeout(() => {
        settle(networkError('The upload stopped responding'));
        xhr.abort();
      }, STALL_MS);
    };
    xhr.upload.onprogress = (e) => {
      alive();
      onSent(e.loaded);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? settle()
        : settle(Object.assign(new Error(`Storage rejected the upload (HTTP ${xhr.status})`), { code: `PUT_${xhr.status}` }));
    // A CORS misconfiguration on the bucket surfaces as a bare network error.
    xhr.onerror = () => settle(networkError('Network error while uploading. If this persists, check the R2 bucket CORS policy.'));
    xhr.onabort = () => settle(Object.assign(new Error('Upload cancelled'), { code: 'ABORTED' }));
    if (signal?.aborted) return settle(Object.assign(new Error('Upload cancelled'), { code: 'ABORTED' }));
    signal?.addEventListener('abort', abort, { once: true });
    alive();
    xhr.send(file);
  });
}

/** Store the grid thumbnail of a saved photo. Throws; callers treat it as optional. */
export async function uploadThumbnail(photoId: UUID, thumb: Blob, signal?: AbortSignal): Promise<void> {
  const { data, error } = await withTimeout(
    supabase.functions.invoke('r2-presign', { body: { action: 'thumb', photoId, size: thumb.size } }),
  );
  if (error) throw await functionError(error);
  await putToR2(data.upload as PresignedUpload, thumb, () => {}, signal);
  const saved = await withTimeout(supabase.rpc('set_photo_thumb', { p_photo_id: photoId }));
  if (saved.error) throw saved.error;
}

/** Upload a profile picture (a small copy, without the photo's metadata) and point the profile at it. */
export function uploadAvatar(file: File): Promise<Result<Profile>> {
  return attempt(async () => {
    const problem = validateImage(file);
    if (problem) throw new Error(problem);
    const bitmap = await createImageBitmap(file).catch(() => null);
    const canvas = bitmap && draw(bitmap, AVATAR_SIDE);
    const picture = canvas && (await toJpeg(canvas, PHOTO_QUALITY));
    bitmap?.close();
    release(canvas);
    if (!picture) throw new Error('Could not read the image');
    const [target] = await presign({ purpose: 'avatar', files: [{ contentType: 'image/jpeg', size: picture.size }] });
    await putToR2(target, picture, () => {});
    const updated = await UserApi.update({ avatar_key: target.key });
    if (updated.error) throw updated.error;
    return updated.data;
  }, 'Could not upload the picture');
}
