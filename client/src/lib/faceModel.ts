// src/lib/faceModel.ts — face detection core shared by the main thread and the
// face worker. No Supabase, no React, no DOM requirement (works in a Worker).
import type * as FaceApiModule from '@vladmandic/face-api';
import type { FaceBox } from '@/types';

export type FaceApi = typeof FaceApiModule;

export const EMBEDDING_DIMENSIONS = 128;
/** Same value as public.face_match_threshold() in SQL. */
export const FACE_MATCH_THRESHOLD = 0.5;
/** Longest side used for detection; bigger images are downscaled (faster, less memory). */
export const MAX_DETECTION_SIDE = 1600;
/**
 * Longest side for the small-face (tiled) scan of uploaded photos. More pixels
 * per distant face = better descriptors for them.
 */
export const MAX_TILED_DETECTION_SIDE = 2048;
/** Longest side of the stored grid thumbnail. */
export const THUMB_MAX_SIDE = 480;
export const THUMB_QUALITY = 0.8;
const MIN_DETECTION_CONFIDENCE = 0.5;
/** Faces smaller than this (px, after downscale) give unreliable descriptors. */
const MIN_FACE_SIDE = 40;
const MAX_FACES_PER_PHOTO = 100;

// Small-face scan. SSD MobileNet squashes its whole input to 512x512
// (face-api: toBatchTensor(512)), so in a 1600px group photo a 60px face reaches
// the detector at ~19px and is missed. Running it again on overlapping tiles
// gives each tile the full 512px budget.
/** Tiling is pointless below this size: the full pass already sees enough detail. */
const MIN_SIDE_FOR_TILING = 1200;
/**
 * Target tile side (px at MAX_TILED_DETECTION_SIDE). The detector pads each
 * tile to a square, so near-square tiles waste nothing. 1024 -> a 4:3 photo
 * gets 3x2 tiles, each face ~1.8x bigger to the detector than the old single
 * 1600px pass. Lower = finds smaller faces, costs more passes.
 */
const TILE_TARGET_SIDE = 1024;
/** Overlap between neighbouring tiles, as a fraction of the tile side; must exceed a small face. */
const TILE_OVERLAP = 0.25;
/** Smallest face kept from the tiled scan (px at MAX_TILED_DETECTION_SIDE). */
const MIN_SMALL_FACE_SIDE = 28;
/** Small faces give weaker descriptors: demand a more confident detection for them. */
const MIN_SMALL_FACE_CONFIDENCE = 0.6;

export interface DetectedFace {
  box: FaceBox;
  score: number;
  embedding: number[];
}

const round = (n: number, digits = 6) => Math.round(n * 10 ** digits) / 10 ** digits;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Pick a tfjs backend and load the three nets.
 *
 * WASM first: WebGL has to compile its shaders on first use, which measured
 * ~33 s on a real machine before the first face came back (then ~0.4 s/photo).
 * WASM needs no warm-up and runs ~1 s/photo from the first image.
 */
export async function initFaceApi(faceapi: FaceApi, modelsUrl: string, wasmUrl: string): Promise<string> {
  // The bundled tfjs exposes these at runtime but face-api's typings omit them.
  const tf = faceapi.tf as unknown as {
    setBackend(name: string): Promise<boolean>;
    setWasmPaths(prefix: string): void;
    ready(): Promise<void>;
    getBackend(): string;
  };
  tf.setWasmPaths(wasmUrl.endsWith('/') ? wasmUrl : `${wasmUrl}/`);
  // setBackend resolves false (does not throw) when a backend can't start.
  for (const backend of ['wasm', 'webgl', 'cpu']) {
    if (await tf.setBackend(backend).catch(() => false)) break;
  }
  await tf.ready();
  await Promise.all([
    faceapi.nets.ssdMobilenetv1.loadFromUri(modelsUrl),
    faceapi.nets.faceLandmark68Net.loadFromUri(modelsUrl),
    faceapi.nets.faceRecognitionNet.loadFromUri(modelsUrl),
  ]);
  return tf.getBackend();
}

interface PixelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RawFace {
  box: PixelBox;
  score: number;
  descriptor: Float32Array;
}

type Tensor3D = ReturnType<FaceApi['tf']['browser']['fromPixels']>;

async function detectInTensor(faceapi: FaceApi, input: Tensor3D, offsetX = 0, offsetY = 0): Promise<RawFace[]> {
  const results = await faceapi
    .detectAllFaces(
      input as unknown as Parameters<FaceApi['detectAllFaces']>[0],
      new faceapi.SsdMobilenetv1Options({ minConfidence: MIN_DETECTION_CONFIDENCE, maxResults: MAX_FACES_PER_PHOTO }),
    )
    .withFaceLandmarks()
    .withFaceDescriptors();
  return results.map((r) => {
    const b = r.detection.box;
    return { box: { x: b.x + offsetX, y: b.y + offsetY, width: b.width, height: b.height }, score: r.detection.score, descriptor: r.descriptor };
  });
}

/** Overlapping square-ish tiles covering width x height. */
export function tileGrid(width: number, height: number, target = TILE_TARGET_SIDE, overlap = TILE_OVERLAP): PixelBox[] {
  const axis = (length: number) => {
    // Fewest tiles of side <= target (with overlap) that cover the axis.
    const perAxis = Math.max(1, Math.ceil((length / target - overlap) / (1 - overlap)));
    // n tiles of side t with overlap o*t cover: t * (n - (n - 1) * o) = length
    const side = Math.ceil(length / (perAxis - (perAxis - 1) * overlap));
    const step = perAxis > 1 ? (length - side) / (perAxis - 1) : 0;
    return Array.from({ length: perAxis }, (_, i) => ({ start: Math.round(i * step), size: Math.min(side, length) }));
  };
  const tiles: PixelBox[] = [];
  for (const row of axis(height)) for (const col of axis(width)) tiles.push({ x: col.start, y: row.start, width: col.size, height: row.size });
  return tiles;
}

/**
 * Two boxes are the same face when they overlap a lot, measured against the
 * smaller one (a face cut by a tile edge is a partial box inside the full one).
 */
function sameFace(a: PixelBox, b: PixelBox): boolean {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  return smaller > 0 && (ix * iy) / smaller > 0.5;
}

/** Keep the most confident detection of each face, preferring larger (less cut-off) boxes. */
export function mergeDetections<F extends { box: PixelBox; score: number }>(faces: F[]): F[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score || b.box.width * b.box.height - a.box.width * a.box.height);
  const kept: F[] = [];
  for (const f of sorted) {
    const dup = kept.findIndex((k) => sameFace(k.box, f.box));
    if (dup === -1) kept.push(f);
    // A tile-edge fragment can outscore the whole face: keep the bigger box.
    else if (f.box.width * f.box.height > kept[dup].box.width * kept[dup].box.height * 1.5) kept[dup] = f;
  }
  return kept;
}

export interface DetectOptions {
  /** Also scan overlapping tiles to catch small/distant faces (uploaded photos, not selfies). */
  smallFaces?: boolean;
}

/** Detect all faces in raw RGBA pixels and compute a 128-d descriptor for each. */
export async function detectInPixels(faceapi: FaceApi, pixels: ImageData, opts: DetectOptions = {}): Promise<DetectedFace[]> {
  // A tensor input keeps face-api off every canvas/DOM code path (worker-safe).
  const tensor = faceapi.tf.browser.fromPixels(pixels);
  try {
    const raw = await detectInTensor(faceapi, tensor);
    let faces = raw.filter((f) => Math.min(f.box.width, f.box.height) >= MIN_FACE_SIDE);

    if (opts.smallFaces && Math.max(pixels.width, pixels.height) >= MIN_SIDE_FOR_TILING) {
      const tiled: RawFace[] = [];
      for (const tile of tileGrid(pixels.width, pixels.height)) {
        const crop = faceapi.tf.slice(tensor, [tile.y, tile.x, 0], [tile.height, tile.width, 3]) as Tensor3D;
        try {
          tiled.push(...(await detectInTensor(faceapi, crop, tile.x, tile.y)));
        } finally {
          crop.dispose();
        }
      }
      const small = [...raw, ...tiled].filter((f) => {
        const side = Math.min(f.box.width, f.box.height);
        if (side >= MIN_FACE_SIDE) return true;
        return side >= MIN_SMALL_FACE_SIDE && f.score >= MIN_SMALL_FACE_CONFIDENCE;
      });
      faces = mergeDetections(small).slice(0, MAX_FACES_PER_PHOTO);
    }

    return faces.map((f) => ({
      box: {
        x: round(clamp01(f.box.x / pixels.width), 5),
        y: round(clamp01(f.box.y / pixels.height), 5),
        w: round(clamp01(f.box.width / pixels.width), 5),
        h: round(clamp01(f.box.height / pixels.height), 5),
      },
      score: round(f.score, 4),
      embedding: Array.from(f.descriptor, (v) => round(v)),
    }));
  } finally {
    tensor.dispose();
  }
}

// -----------------------------------------------------------------------------
// Canvas helpers (OffscreenCanvas when available, else a DOM canvas)
// -----------------------------------------------------------------------------
type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type Drawable = ImageBitmap | HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;

export function fitWithin(width: number, height: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function makeCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

/** Draw `source` scaled to fit `maxSide`. */
export function drawScaled(source: Drawable, srcWidth: number, srcHeight: number, maxSide: number): AnyCanvas {
  const { width, height } = fitWithin(srcWidth, srcHeight, maxSide);
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!ctx) throw new Error('Canvas 2D is not available');
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

export function canvasPixels(canvas: AnyCanvas): ImageData {
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

export function canvasToJpeg(canvas: AnyCanvas, quality = THUMB_QUALITY): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/jpeg', quality });
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode thumbnail'))), 'image/jpeg', quality),
  );
}

/** Decode a Blob or URL to an ImageBitmap with EXIF orientation applied. */
export async function decodeImage(source: Blob | string): Promise<ImageBitmap> {
  let blob: Blob;
  if (typeof source === 'string') {
    let res: Response;
    try {
      res = await fetch(source, { mode: 'cors', credentials: 'omit' });
    } catch {
      throw new Error('Could not download the image (check the R2 bucket CORS policy)');
    }
    if (!res.ok) throw new Error(`Could not download the image (HTTP ${res.status})`);
    blob = await res.blob();
  } else {
    blob = source;
  }
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Could not read the image');
  }
}

export interface AnalyzeOptions {
  detect: boolean;
  thumbnail: boolean;
  /** Tiled scan for small/distant faces (slower; for uploaded photos). */
  smallFaces?: boolean;
}

export interface AnalyzeResult {
  faces: DetectedFace[] | null;
  thumbnail: Blob | null;
  width: number;
  height: number;
}

/** Decode once, then detect faces and/or render a thumbnail. */
export async function analyzeWith(faceapi: FaceApi | null, source: Blob | string, opts: AnalyzeOptions): Promise<AnalyzeResult> {
  const bitmap = await decodeImage(source);
  try {
    let faces: DetectedFace[] | null = null;
    if (opts.detect) {
      if (!faceapi) throw new Error('Face models are not loaded');
      const side = opts.smallFaces ? MAX_TILED_DETECTION_SIDE : MAX_DETECTION_SIDE;
      const canvas = drawScaled(bitmap, bitmap.width, bitmap.height, side);
      faces = await detectInPixels(faceapi, canvasPixels(canvas), { smallFaces: opts.smallFaces });
    }
    const thumbnail = opts.thumbnail
      ? await canvasToJpeg(drawScaled(bitmap, bitmap.width, bitmap.height, THUMB_MAX_SIDE))
      : null;
    return { faces, thumbnail, width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}
