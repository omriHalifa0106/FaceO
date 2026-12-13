// src/lib/storage.ts — direct browser -> Cloudflare R2 uploads.
//
// Flow per file:
//   1. r2-presign edge function returns { key, uploadUrl } (auth + membership checked there)
//   2. PUT the bytes straight to R2 (progress via XHR)
//   3. insert the photos row in Supabase (key + metadata only)

import { supabase } from '@/lib/supabaseClient';
import { attempt, toAppError, type AppError, type Result } from '@/lib/result';
import { Group as GroupApi, Photo as PhotoApi, User as UserApi, functionError } from '@/api/entities';
import type { Photo, Profile, UUID } from '@/types';

export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const PRESIGN_BATCH = 50; // must match MAX_FILES_PER_REQUEST in the edge function
const UPLOAD_CONCURRENCY = 3;

interface PresignedUpload {
  key: string;
  uploadUrl: string;
  publicUrl: string;
  headers: Record<string, string>;
}

export type UploadStage = 'queued' | 'uploading' | 'saving' | 'processing' | 'done' | 'error';

/**
 * One photo to upload. A device File is already in memory; an imported file
 * (Google Drive) is fetched by load() only when its upload starts.
 */
export interface UploadSource {
  name: string;
  type: string;
  size: number;
  /** Stored on the photo row, e.g. 'drive:<fileId>'; unique per group. */
  sourceRef?: string;
  load: (signal?: AbortSignal) => Promise<Blob>;
}

export const fileSource = (file: File): UploadSource => ({
  name: file.name,
  type: file.type,
  size: file.size,
  load: async () => file,
});

export interface UploadProgress {
  index: number;
  name: string;
  stage: UploadStage;
  /** 0..100 for the byte upload */
  percent: number;
  photo?: Photo;
  error?: AppError;
}

export interface UploadOptions {
  onProgress?: (p: UploadProgress) => void;
  /**
   * Runs after the photo row exists, with the original bytes still in memory
   * (used to detect faces and render the thumbnail without downloading again).
   * Errors here do not fail the upload.
   */
  afterSave?: (photo: Photo, file: Blob) => Promise<void>;
  signal?: AbortSignal;
}

// -----------------------------------------------------------------------------
// Validation & metadata
// -----------------------------------------------------------------------------
export function validateImage(file: Pick<File, 'name' | 'type' | 'size'>, maxBytes = MAX_PHOTO_BYTES): string | null {
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return `${file.name}: only JPEG, PNG or WebP images are supported`;
  }
  if (file.size === 0) return `${file.name}: the file is empty`;
  if (file.size > maxBytes) return `${file.name}: larger than ${Math.round(maxBytes / 1048576)} MB`;
  return null;
}

async function readDimensions(file: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const dims = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dims;
  } catch {
    return null;
  }
}

// -----------------------------------------------------------------------------
// Edge function + R2
// -----------------------------------------------------------------------------
async function presign(body: Record<string, unknown>): Promise<PresignedUpload[]> {
  const { data, error } = await supabase.functions.invoke('r2-presign', { body: { action: 'upload', ...body } });
  if (error) throw await functionError(error);
  if (!data?.uploads) throw new Error('Upload service returned an unexpected response');
  return data.uploads as PresignedUpload[];
}

function putToR2(
  target: PresignedUpload,
  file: Blob,
  onPercent: (percent: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', target.uploadUrl);
    for (const [k, v] of Object.entries(target.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onPercent(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(Object.assign(new Error(`Storage rejected the upload (HTTP ${xhr.status})`), { code: String(xhr.status) }));
    // A CORS misconfiguration on the bucket surfaces as a bare network error.
    xhr.onerror = () =>
      reject(new Error('Network error while uploading. If this persists, check the R2 bucket CORS policy.'));
    xhr.onabort = () => reject(Object.assign(new Error('Upload cancelled'), { code: 'ABORTED' }));
    if (signal) {
      if (signal.aborted) return xhr.abort();
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(file);
  });
}

/** Run async tasks with a fixed concurrency. */
async function pool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await worker(queue.shift() as T);
  });
  await Promise.all(runners);
}

// -----------------------------------------------------------------------------
// Public API
// -----------------------------------------------------------------------------

/**
 * Upload many photos to a group. Never throws: each file ends as 'done' or
 * 'error' and the final array is returned.
 */
export async function uploadPhotos(groupId: UUID, sources: UploadSource[], opts: UploadOptions = {}): Promise<UploadProgress[]> {
  const states: UploadProgress[] = sources.map((src, index) => ({ index, name: src.name, stage: 'queued', percent: 0 }));
  const emit = (s: UploadProgress) => opts.onProgress?.({ ...s });
  const failItem = (s: UploadProgress, err: unknown) => {
    s.stage = 'error';
    s.error = toAppError(err, 'Upload failed');
    emit(s);
  };

  // Client-side validation first (the edge function re-validates).
  let valid: UploadProgress[] = [];
  for (const s of states) {
    const problem = validateImage(sources[s.index]);
    if (problem) failItem(s, problem);
    else valid.push(s);
  }

  // Plan photo cap: refuse the overflow before sending any bytes to R2, so a
  // full group doesn't leave orphaned files in storage. The database enforces
  // the cap regardless (photos_enforce_limit); this is only to fail early.
  const usage = await GroupApi.planUsage(groupId);
  if (usage.data?.max_photos != null) {
    const room = Math.max(0, usage.data.max_photos - usage.data.photo_count);
    valid.slice(room).forEach((s) => failItem(s, 'This group has reached its photo limit'));
    valid = valid.slice(0, room);
  }

  const processing: Promise<void>[] = [];
  for (let i = 0; i < valid.length; i += PRESIGN_BATCH) {
    if (opts.signal?.aborted) break;
    const batch = valid.slice(i, i + PRESIGN_BATCH);

    let targets: PresignedUpload[];
    try {
      targets = await presign({
        purpose: 'photo',
        groupId,
        files: batch.map((s) => ({ contentType: sources[s.index].type, size: sources[s.index].size })),
      });
    } catch (err) {
      batch.forEach((s) => failItem(s, err));
      continue;
    }

    await pool(
      batch.map((s, j) => ({ s, target: targets[j] })),
      UPLOAD_CONCURRENCY,
      async ({ s, target }) => {
        const src = sources[s.index];
        try {
          if (opts.signal?.aborted) return; // left 'queued' -> reported as cancelled
          s.stage = 'uploading';
          emit(s);
          const file = await src.load(opts.signal);
          // The presigned URL was made for the declared size and type.
          if (file.size !== src.size) throw new Error(`${src.name}: the file changed while uploading`);
          await putToR2(target, file, (pct) => {
            s.percent = pct;
            emit(s);
          }, opts.signal);

          s.stage = 'saving';
          emit(s);
          const dims = await readDimensions(file);
          const created = await PhotoApi.create({
            group_id: groupId,
            storage_key: target.key,
            mime_type: src.type,
            size_bytes: src.size,
            width: dims?.width ?? null,
            height: dims?.height ?? null,
            ...(src.sourceRef ? { source_ref: src.sourceRef } : {}),
          });
          if (created.error) {
            // Someone imported this file into the group meanwhile (unique
            // group_id+source_ref). The R2 object stays orphaned: there is no
            // row to delete it through; rare, since imports skip known refs first.
            if (src.sourceRef && created.error.code === '23505') throw new Error('This photo was already imported');
            throw created.error;
          }
          s.photo = created.data;

          s.percent = 100;
          if (opts.afterSave) {
            // Hand off to the (serial) face worker and free this upload slot
            // immediately, so slow processing never holds back the uploads.
            s.stage = 'processing';
            emit(s);
            const photo = created.data;
            processing.push(
              opts
                .afterSave(photo, file)
                .catch((err) => {
                  // Face processing can be retried later from the group page.
                  if (import.meta.env.DEV) console.warn('[upload] afterSave failed', err);
                })
                .then(() => {
                  s.stage = 'done';
                  emit(s);
                }),
            );
          } else {
            s.stage = 'done';
            emit(s);
          }
        } catch (err) {
          failItem(s, err);
        }
      },
    );
  }

  // Uploads are finished; wait for the queued face/thumbnail processing.
  await Promise.all(processing);

  // Anything still queued was cancelled.
  states.filter((s) => s.stage === 'queued').forEach((s) => failItem(s, { message: 'Upload cancelled', code: 'ABORTED' }));
  return states;
}

/**
 * Upload a photo's grid thumbnail (JPEG) next to the original and record it.
 * The key is derived server-side from the photo, never chosen by the client.
 */
export async function uploadThumbnail(photoId: UUID, thumbnail: Blob): Promise<string> {
  const { data, error } = await supabase.functions.invoke('r2-presign', {
    body: { action: 'thumb', photoId, size: thumbnail.size },
  });
  if (error) throw await functionError(error);
  const target = data?.upload as PresignedUpload | undefined;
  if (!target) throw new Error('Upload service returned an unexpected response');
  await putToR2(target, thumbnail, () => {});
  const { data: key, error: rpcError } = await supabase.rpc('set_photo_thumb', { p_photo_id: photoId });
  if (rpcError) throw rpcError;
  return key as string;
}

/** Upload a profile picture and point the profile at it. */
export function uploadAvatar(file: File): Promise<Result<Profile>> {
  return attempt(async () => {
    const problem = validateImage(file, MAX_AVATAR_BYTES);
    if (problem) throw new Error(problem);
    const [target] = await presign({ purpose: 'avatar', files: [{ contentType: file.type, size: file.size }] });
    await putToR2(target, file, () => {});
    const updated = await UserApi.update({ avatar_key: target.key });
    if (updated.error) throw updated.error;
    return updated.data;
  }, 'Could not upload the picture');
}
