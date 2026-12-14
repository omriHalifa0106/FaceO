// src/lib/faceRecognition.ts — talking to the FaceO face service.
//
// Faces are found and described on our server (worker/ in this repo), not in
// the browser: uploads only store the photo, and the database wakes the
// service, which tags the faces in the background (the app may be closed).
// The browser never computes or receives a face vector.
//
// Calls that need the service directly carry the user's session token:
//   POST {VITE_FACE_WORKER_URL}/enroll       selfies -> face profile
//   POST {VITE_FACE_WORKER_URL}/manual-face  a face the user boxed by hand
// Everything else is a regular Supabase RPC.

import { supabase } from '@/lib/supabaseClient';
import { attempt, type Result } from '@/lib/result';
import type { FaceBox, UUID } from '@/types';

/** Bump when the consent text in FaceConsent changes materially. */
export const FACE_CONSENT_VERSION = 'v2-2026-12';

/** Selfies per enrollment (the service accepts up to 5). */
export const MAX_ENROLL_SAMPLES = 3;

const SERVICE_URL = (import.meta.env.VITE_FACE_WORKER_URL ?? '').replace(/\/+$/, '');

/** Error from the face service: `code` is stable, `index` points at a selfie. */
export class FaceServiceError extends Error {
  code: string;
  index: number | null;

  constructor(code: string, message: string, index: number | null = null) {
    super(message);
    this.name = 'FaceServiceError';
    this.code = code;
    this.index = index;
  }
}

// English messages the i18n layer already knows how to translate.
function enrollMessage(code: string, index: number | null, fallback: string): string {
  const n = index != null ? index + 1 : null;
  switch (code) {
    case 'no_face':
      return n ? `Photo ${n}: no face found. Use a well-lit, front-facing photo.` : fallback;
    case 'several_faces':
      return n ? `Photo ${n}: more than one face. Only you should be in the picture.` : fallback;
    case 'unclear_face':
      return n ? `Photo ${n}: the face is not clear enough.` : fallback;
    case 'different_person':
      return n ? `Photo ${n} does not look like the same person as photo 1.` : fallback;
    case 'unreadable':
      return n ? `Photo ${n} could not be read.` : fallback;
    default:
      return fallback;
  }
}

async function callService<T>(path: string, body: BodyInit, json = false): Promise<T> {
  if (!SERVICE_URL) throw new FaceServiceError('not_configured', 'The face service is not configured');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new FaceServiceError('unauthorized', 'You need to sign in first.');

  let res: Response;
  try {
    res = await fetch(`${SERVICE_URL}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body,
    });
  } catch {
    throw new FaceServiceError('network', 'Could not reach the face service. Check your connection and try again.');
  }
  const payload = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; index?: number } } | null;
  if (!res.ok) {
    const err = payload?.error;
    const code = err?.code ?? String(res.status);
    const index = typeof err?.index === 'number' ? err.index : null;
    throw new FaceServiceError(code, enrollMessage(code, index, err?.message ?? 'Something went wrong'), index);
  }
  return payload as T;
}

// -----------------------------------------------------------------------------
// Face profile
// -----------------------------------------------------------------------------
export type FaceProfileStatus = 'none' | 'outdated' | 'ready';

/**
 * Send 1..MAX_ENROLL_SAMPLES selfies to the face service. It checks each one
 * (exactly one clear face, same person), keeps only the numeric face profile
 * (the selfies are not stored) and links the user's existing photos.
 */
export function enrollMyFace(samples: Blob[]): Promise<Result<{ linkedPhotos: number }>> {
  return attempt(async () => {
    if (samples.length === 0) throw new Error('Add at least one photo of your face');
    if (samples.length > 5) throw new Error('Use at most 5 photos');
    const form = new FormData();
    samples.forEach((blob, i) => form.append('photos', blob, `selfie-${i + 1}.jpg`));
    const res = await callService<{ sample_count: number; linked_photos?: number }>('/enroll', form);
    return { linkedPhotos: Number(res.linked_photos ?? 0) };
  }, 'Could not save your face profile');
}

/** Is my face profile usable by the current model? */
export function getFaceProfileStatus(): Promise<Result<FaceProfileStatus>> {
  return attempt(async () => {
    const { data, error } = await supabase.rpc('my_face_profile_status');
    if (error) throw error;
    return (data ?? 'none') as FaceProfileStatus;
  }, 'Could not load your face profile');
}

/** Record the user's explicit consent to biometric processing (required to enroll). */
export function giveFaceConsent(): Promise<Result<string>> {
  return attempt(async () => {
    const { data, error } = await supabase.rpc('give_face_consent', { p_version: FACE_CONSENT_VERSION });
    if (error) throw error;
    return data as string;
  }, 'Could not record your consent');
}

/** Withdraw consent: deletes the face profile and the consent record. */
export function withdrawFaceConsent(): Promise<Result<true>> {
  return attempt(async () => {
    const { error } = await supabase.rpc('withdraw_face_consent');
    if (error) throw error;
    return true as const;
  }, 'Could not withdraw consent');
}

// -----------------------------------------------------------------------------
// Photos
// -----------------------------------------------------------------------------
export interface MarkedFace {
  tag_id: UUID;
  user_id: UUID | null;
  guest_id: UUID | null;
  box: FaceBox;
  match_distance: number | null;
}

/**
 * A face the detector missed, boxed by the user (0..1 of the photo). The
 * service finds the face inside the box (or uses the box as drawn) and tags
 * it like any other face.
 */
export function markFace(photoId: UUID, box: FaceBox): Promise<Result<{ tag: MarkedFace; detected: boolean }>> {
  return attempt(async () => {
    const res = await callService<{ tag: MarkedFace; method: 'detected' | 'box' }>(
      '/manual-face',
      JSON.stringify({ photo_id: photoId, box }),
      true,
    );
    return { tag: res.tag, detected: res.method === 'detected' };
  }, 'Could not mark the face');
}

/** Ask the service to look at a failed photo again. Returns its new face_status. */
export function requestFaceScan(photoId: UUID): Promise<Result<string>> {
  return attempt(async () => {
    const { data, error } = await supabase.rpc('request_face_scan', { p_photo_id: photoId });
    if (error) throw error;
    return String(data);
  }, 'Could not retry this photo');
}
