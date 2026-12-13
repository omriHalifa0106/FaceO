// src/lib/googleDrive.ts — read photos from a publicly shared Google Drive link.
//
// Works with links shared as "Anyone with the link": a folder (subfolders
// included) or a single file. No Google sign-in: Drive API v3 with an API key
// (VITE_GOOGLE_API_KEY) can read public files. The key is visible to anyone
// using the app, which is how browser keys work; restrict it in Google Cloud
// to the Drive API only, so the worst misuse is spending its free quota.
//
// Files are listed first (metadata only) and each one is downloaded only when
// its upload starts (see lib/storage.ts UploadSource), so a 500-photo folder
// never sits in memory at once.

import { ACCEPTED_IMAGE_TYPES, MAX_PHOTO_BYTES, type UploadSource } from '@/lib/storage';

const API = 'https://www.googleapis.com/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
/** Stop walking huge trees: an event folder is far below these. */
const MAX_FOLDERS = 200;
const MAX_FILES = 5000;

export const DRIVE_API_KEY: string = (import.meta.env.VITE_GOOGLE_API_KEY ?? '').trim();
export const HAS_DRIVE_IMPORT = DRIVE_API_KEY.length > 0;

export interface DriveLink {
  kind: 'folder' | 'file';
  id: string;
  /** Some older shared links need their resource key to be readable. */
  resourceKey?: string;
}

export interface DriveImage {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /** Folder path inside the shared folder, e.g. "Ceremony/Family"; '' at the top. */
  folder: string;
  resourceKey?: string;
}

export interface DriveListing {
  /** Name of the shared folder or file. */
  name: string;
  images: DriveImage[];
  /** Files that aren't JPEG/PNG/WebP (HEIC, videos, documents…). */
  unsupported: number;
  /** Images over the size limit. */
  tooLarge: number;
  /** True if the walk stopped at MAX_FOLDERS / MAX_FILES. */
  truncated: boolean;
}

const ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

/** The source_ref stored on photos imported from Drive (see the photo_source_ref migration). */
export const driveSourceRef = (fileId: string) => `drive:${fileId}`;

/**
 * Accepts the usual shapes of a Drive share link:
 *   drive.google.com/drive/folders/<id>          (also /drive/u/0/folders/<id>)
 *   drive.google.com/file/d/<id>/view
 *   drive.google.com/open?id=<id>, …/uc?id=<id>
 * Returns null for anything else (including Google Photos album links).
 */
export function parseDriveLink(input: string): DriveLink | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (!/^(drive|docs)\.google\.com$/.test(url.hostname)) return null;
  const resourceKey = url.searchParams.get('resourcekey') ?? undefined;

  const folder = url.pathname.match(/\/folders\/([^/?#]+)/);
  if (folder && ID_RE.test(folder[1])) return { kind: 'folder', id: folder[1], resourceKey };

  const file = url.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([^/?#]+)/);
  if (file && ID_RE.test(file[1])) return { kind: 'file', id: file[1], resourceKey };

  const id = url.searchParams.get('id');
  if (id && ID_RE.test(id)) return { kind: 'file', id, resourceKey }; // kind is checked against the metadata
  return null;
}

// -----------------------------------------------------------------------------
// Drive API calls
// -----------------------------------------------------------------------------
interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  resourceKey?: string;
  shortcutDetails?: { targetId: string; targetMimeType: string };
}

/** Errors worded for the user; the i18n errors map translates them. */
async function driveError(res: Response): Promise<Error> {
  let reason = '';
  try {
    const body = (await res.json()) as { error?: { errors?: { reason?: string }[]; message?: string } };
    reason = body.error?.errors?.[0]?.reason ?? '';
  } catch {
    /* not JSON */
  }
  if (res.status === 404) {
    return new Error('Drive link not found. Make sure it is shared as "Anyone with the link"');
  }
  if (res.status === 403 && /rateLimit|userRateLimit|quota/i.test(reason)) {
    return new Error('Google Drive is busy. Try again in a few minutes');
  }
  if (res.status === 403 && /cannotDownload|downloadQuota/i.test(reason)) {
    return new Error('The owner of this Drive folder blocked downloads');
  }
  if (res.status === 400 || res.status === 403) {
    // keyInvalid / accessNotConfigured / ipRefererBlocked … : a setup problem, not the user's.
    if (/key|accessNotConfigured|Referer|forbidden/i.test(reason) || !reason) {
      return new Error('Google Drive import is not set up correctly (API key)');
    }
  }
  return Object.assign(new Error(`Google Drive error (HTTP ${res.status})`), { code: String(res.status) });
}

function resourceKeyHeader(keys: Map<string, string>): HeadersInit | undefined {
  if (!keys.size) return undefined;
  return { 'X-Goog-Drive-Resource-Keys': [...keys].map(([id, key]) => `${id}/${key}`).join(',') };
}

async function driveGet(path: string, params: Record<string, string>, keys: Map<string, string>, signal?: AbortSignal) {
  const qs = new URLSearchParams({ ...params, key: DRIVE_API_KEY, supportsAllDrives: 'true' });
  const res = await fetch(`${API}${path}?${qs}`, { headers: resourceKeyHeader(keys), signal });
  if (!res.ok) throw await driveError(res);
  return res;
}

const FILE_FIELDS = 'id,name,mimeType,size,resourceKey,shortcutDetails(targetId,targetMimeType)';

/**
 * List every image a shared link points to. Never downloads file contents.
 * Throws an Error with a user-facing message.
 */
export async function listDriveImages(
  link: DriveLink,
  opts: { signal?: AbortSignal; onProgress?: (found: number) => void } = {},
): Promise<DriveListing> {
  if (!HAS_DRIVE_IMPORT) throw new Error('Google Drive import is not set up correctly (API key)');
  const keys = new Map<string, string>();
  if (link.resourceKey) keys.set(link.id, link.resourceKey);

  const root = (await (await driveGet(`/${link.id}`, { fields: FILE_FIELDS }, keys, opts.signal)).json()) as DriveFile;
  const listing: DriveListing = { name: root.name, images: [], unsupported: 0, tooLarge: 0, truncated: false };

  const consider = (f: DriveFile, folder: string) => {
    const size = Number(f.size ?? 0);
    if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(f.mimeType) || size <= 0) listing.unsupported++;
    else if (size > MAX_PHOTO_BYTES) listing.tooLarge++;
    else listing.images.push({ id: f.id, name: f.name, mimeType: f.mimeType, size, folder, resourceKey: f.resourceKey ?? keys.get(f.id) });
  };

  if (root.mimeType !== FOLDER_MIME) {
    consider(root, '');
    return listing;
  }

  // Breadth-first walk of the folder tree.
  const pending: { id: string; path: string }[] = [{ id: root.id, path: '' }];
  const seen = new Set<string>([root.id]);
  let folders = 0;
  while (pending.length) {
    if (++folders > MAX_FOLDERS || listing.images.length >= MAX_FILES) {
      listing.truncated = true;
      break;
    }
    const { id, path } = pending.shift()!;
    let pageToken: string | undefined;
    do {
      const params: Record<string, string> = {
        q: `'${id}' in parents and trashed = false`,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: '1000',
        orderBy: 'name_natural',
        includeItemsFromAllDrives: 'true',
      };
      if (pageToken) params.pageToken = pageToken;
      const page = (await (await driveGet('', params, keys, opts.signal)).json()) as {
        files?: DriveFile[];
        nextPageToken?: string;
      };
      for (const f of page.files ?? []) {
        if (f.resourceKey) keys.set(f.id, f.resourceKey);
        // A shortcut to a folder is followed; a shortcut to a file is skipped
        // (its target may not be shared, and it is usually a duplicate).
        const isFolder =
          f.mimeType === FOLDER_MIME || (f.mimeType === SHORTCUT_MIME && f.shortcutDetails?.targetMimeType === FOLDER_MIME);
        const folderId = f.mimeType === FOLDER_MIME ? f.id : f.shortcutDetails?.targetId;
        if (isFolder && folderId) {
          if (!seen.has(folderId)) {
            seen.add(folderId);
            pending.push({ id: folderId, path: path ? `${path}/${f.name}` : f.name });
          }
        } else if (f.mimeType === SHORTCUT_MIME) {
          listing.unsupported++;
        } else {
          consider(f, path);
        }
      }
      opts.onProgress?.(listing.images.length);
      pageToken = page.nextPageToken;
    } while (pageToken && listing.images.length < MAX_FILES);
  }
  if (listing.images.length > MAX_FILES) {
    listing.images.length = MAX_FILES;
    listing.truncated = true;
  }
  return listing;
}

/** Download one file's bytes. Throws an Error with a user-facing message. */
export async function downloadDriveFile(image: DriveImage, signal?: AbortSignal): Promise<Blob> {
  const keys = new Map<string, string>();
  if (image.resourceKey) keys.set(image.id, image.resourceKey);
  const res = await driveGet(`/${image.id}`, { alt: 'media' }, keys, signal);
  const blob = await res.blob();
  // Drive may answer with a generic type; the photo row needs the real one.
  return blob.type === image.mimeType ? blob : new Blob([blob], { type: image.mimeType });
}

/** Turn listed Drive images into lazy upload sources (downloaded when their upload starts). */
export function driveUploadSources(images: DriveImage[]): UploadSource[] {
  return images.map((img) => ({
    name: img.folder ? `${img.folder}/${img.name}` : img.name,
    type: img.mimeType,
    size: img.size,
    sourceRef: driveSourceRef(img.id),
    load: (signal) => downloadDriveFile(img, signal),
  }));
}
