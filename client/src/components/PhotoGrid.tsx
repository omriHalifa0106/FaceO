// src/components/PhotoGrid.tsx — responsive photo grid with status badges and
// optional multi-select (long-press a photo, or a "Select" button, to start).
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Image as ImageIcon, ImageOff, Loader2, RefreshCw, Users } from 'lucide-react';
import { r2PublicUrl } from '@/lib/supabaseClient';
import type { Photo } from '@/types';
import { useI18n } from '@/i18n/I18nProvider';
import { Button, cn } from '@/components/ui';
import type { Selection } from '@/hooks/useSelection';

const LONG_PRESS_MS = 450;
/** A finger that moves this far is scrolling, not long-pressing. */
const MOVE_TOLERANCE_PX = 10;
/**
 * Roughly the first screen of the grid (3-4 columns): these load right away
 * and first; the rest lazy-load as they scroll into view.
 */
const EAGER_COUNT = 12;
/** Size of the worker's thumbnails (worker/faceo_worker/pipeline.py THUMB_MAX_SIDE). */
const THUMB_SIDE = 480;

/** A failed thumbnail gets one more try by itself after this long. */
const AUTO_RETRY_MS = 2000;
/** A first-screen thumbnail (~40 KB) with no answer for this long counts as failed. */
const THUMB_STALL_MS = 20_000;
/** Loads quicker than this need no indicator (it would only flash). */
const PILL_AFTER_MS = 300;
/** Results of image loads are collected this long, so the grid isn't redrawn for every photo. */
const SETTLE_BATCH_MS = 100;
/** The first screen still isn't there after this long: say it's the connection. */
const SLOW_MS = 6000;
/** A thumbnail normally exists within minutes; after this, don't wait for it any longer. */
const THUMB_WAIT_MS = 10 * 60 * 1000;

const GRID = 'grid grid-cols-3 gap-1 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4';

/** Placeholder with the grid's exact shape, while the list of photos loads. */
export function GridSkeleton({ count = EAGER_COUNT }: { count?: number }) {
  const { t } = useI18n();
  return (
    <div role="status">
      <p className="mb-3 flex items-center gap-2 text-sm text-slate-500">
        <Loader2 size={16} className="animate-spin" /> {t.photos.loadingGallery}
      </p>
      <div className={GRID} aria-hidden>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="aspect-square bg-slate-200 sm:rounded-2xl" />
        ))}
      </div>
    </div>
  );
}

/** Over the grid (moves nothing) until the first screen of thumbnails is in. */
function LoadingPill({ done, total }: { done: number; total: number }) {
  const { t } = useI18n();
  const [stage, setStage] = useState<'wait' | 'show' | 'slow'>('wait');
  useEffect(() => {
    const timers = [setTimeout(() => setStage('show'), PILL_AFTER_MS), setTimeout(() => setStage('slow'), SLOW_MS)];
    return () => timers.forEach(clearTimeout);
  }, []);
  if (stage === 'wait') return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center" role="status">
      <span className="inline-flex items-center gap-2 rounded-full bg-slate-900/80 px-3 py-1.5 text-xs font-medium text-white shadow">
        <Loader2 size={13} className="animate-spin" /> {stage === 'slow' ? t.photos.loadingSlow(done, total) : t.photos.loadingFirst(done, total)}
      </span>
    </div>
  );
}

/**
 * One grid image on a fixed square tile, so nothing moves. Only thumbnails: the
 * full photo is fetched when it is opened. A photo that never got a thumbnail
 * is the one exception, at low priority.
 */
function GridImage({
  thumb,
  original,
  preparing,
  eager,
  className,
  onSettled,
}: {
  thumb: string | null;
  original: string | null;
  /** New photo whose thumbnail is still being made. */
  preparing: boolean;
  eager: boolean;
  className?: string;
  onSettled: (ok: boolean) => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const fail = () => {
    if (attempt === 0) timer.current = setTimeout(() => setAttempt(1), AUTO_RETRY_MS);
    else {
      setState('error');
      onSettled(false);
    }
  };
  // The browser waits for a hung image without ever reporting an error. Only
  // for the first screen: a lazy one may simply not have been asked for yet.
  const watched = eager && !!thumb && state === 'loading';
  const latestFail = useRef(fail);
  useEffect(() => {
    latestFail.current = fail;
  });
  useEffect(() => {
    if (!watched) return;
    const stall = setTimeout(() => latestFail.current(), THUMB_STALL_MS);
    return () => clearTimeout(stall);
  }, [watched, attempt]);

  const src = thumb ?? (preparing ? null : original);
  if (!src || state === 'error') {
    return (
      <span className="flex h-full w-full flex-col items-center justify-center gap-1 px-1 text-center text-[11px] text-slate-500">
        {state === 'error' ? <ImageOff size={20} /> : <ImageIcon size={20} />}
        {state === 'error' ? t.photos.tileFailed : t.photos.tilePreparing}
      </span>
    );
  }
  return (
    <>
      {state === 'loading' && <span className="absolute inset-0 bg-slate-200" aria-hidden />}
      <img
        key={attempt}
        src={src}
        alt=""
        width={THUMB_SIDE}
        height={THUMB_SIDE}
        loading={eager ? 'eager' : 'lazy'}
        fetchPriority={eager && thumb ? 'high' : thumb ? 'auto' : 'low'}
        decoding="async"
        draggable={false}
        onLoad={() => {
          clearTimeout(timer.current); // it was only late
          setState('ready');
          onSettled(true);
        }}
        onError={fail}
        className={cn('relative h-full w-full object-cover transition duration-150', state === 'ready' ? 'opacity-100' : 'opacity-0', className)}
      />
    </>
  );
}

export default function PhotoGrid<P extends Photo>({
  photos,
  onOpen,
  caption,
  selection,
}: {
  photos: P[];
  onOpen?: (photo: P, index: number) => void;
  caption?: (photo: P) => string | null;
  /** Enables multi-select. While selecting, a tap toggles instead of opening. */
  selection?: Selection<P>;
}) {
  const { t } = useI18n();
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const longPressed = useRef(false);

  const [openedAt] = useState(() => Date.now());
  // By image, not photo: a photo that gets its thumbnail later loads again.
  const [settled, setSettled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [retries, setRetries] = useState<ReadonlyMap<string, number>>(new Map());
  const batch = useRef(new Map<string, boolean>());
  const batchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushSoon = () => {
    batchTimer.current ??= setTimeout(() => {
      batchTimer.current = undefined;
      const results = batch.current;
      batch.current = new Map();
      setSettled((prev) => new Map([...prev, ...results]));
    }, SETTLE_BATCH_MS);
  };
  useEffect(() => {
    // Cached images can load before this runs, and StrictMode runs the cleanup
    // below once right after mounting: whatever was collected must still be sent.
    if (batch.current.size) flushSoon();
    return () => {
      clearTimeout(batchTimer.current);
      batchTimer.current = undefined;
    };
  }, []);
  const settle = (id: string, ok: boolean, index: number) => {
    // Success further down changes nothing on screen, unless it had failed before.
    if (ok && index >= EAGER_COUNT && settled.get(id) !== false && !batch.current.has(id)) return;
    batch.current.set(id, ok);
    flushSoon();
  };
  const isPreparing = (p: P) => !p.thumb_key && p.face_status === 'pending' && openedAt - Date.parse(p.created_at) < THUMB_WAIT_MS;

  const first = photos.slice(0, EAGER_COUNT).filter((p) => !isPreparing(p));
  const firstDone = first.filter((p) => settled.has(p.id)).length;
  const failed = photos.filter((p) => settled.get(p.id) === false);

  const retryFailed = () => {
    setRetries((prev) => new Map([...prev, ...failed.map((p) => [p.id, (prev.get(p.id) ?? 0) + 1] as const)]));
    setSettled((prev) => new Map([...prev].filter(([, ok]) => ok)));
  };
  const anyFailed = failed.length > 0;
  const latestRetry = useRef(retryFailed);
  useEffect(() => {
    latestRetry.current = retryFailed;
  });
  useEffect(() => {
    if (!anyFailed) return;
    const onOnline = () => latestRetry.current();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [anyFailed]);

  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  return (
    <div>
    {anyFailed && (
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900" role="alert">
        {t.photos.tilesFailed(failed.length)}
        <Button variant="secondary" className="min-h-11" onClick={retryFailed}>
          <RefreshCw size={15} /> {t.common.retry}
        </Button>
      </div>
    )}
    <div className="relative">
    {firstDone < first.length && <LoadingPill done={firstDone} total={first.length} />}
    <div className={GRID}>
      {photos.map((photo, i) => {
        const thumb = r2PublicUrl(photo.thumb_key);
        const original = r2PublicUrl(photo.storage_key);
        const text = caption?.(photo);
        const isSelected = !!selection?.selected.has(photo.id);
        return (
          <button
            key={photo.id}
            type="button"
            aria-pressed={selection?.selecting ? isSelected : undefined}
            onPointerDown={(e) => {
              if (!selection || e.pointerType === 'mouse') return;
              longPressed.current = false;
              cancelPress();
              press.current = {
                x: e.clientX,
                y: e.clientY,
                timer: setTimeout(() => {
                  longPressed.current = true;
                  press.current = null;
                  if (selection.selecting) selection.toggle(photo);
                  else selection.start(photo);
                  navigator.vibrate?.(15);
                }, LONG_PRESS_MS),
              };
            }}
            onPointerMove={(e) => {
              const p = press.current;
              if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > MOVE_TOLERANCE_PX) cancelPress();
            }}
            onPointerUp={cancelPress}
            onPointerCancel={cancelPress}
            onContextMenu={(e) => selection && e.preventDefault()}
            onClick={() => {
              if (longPressed.current) {
                longPressed.current = false; // the long-press already acted
                return;
              }
              if (selection?.selecting) selection.toggle(photo);
              else onOpen?.(photo, i);
            }}
            className={cn(
              'group relative aspect-square touch-manipulation select-none overflow-hidden bg-slate-100 text-start [-webkit-touch-callout:none] focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 sm:rounded-2xl',
              isSelected && 'ring-4 ring-inset ring-teal-500',
            )}
          >
            <GridImage
              // Starts over when the thumbnail arrives, or when a failed one is retried.
              key={`${photo.thumb_key ?? ''}:${retries.get(photo.id) ?? 0}`}
              thumb={thumb}
              original={original}
              preparing={isPreparing(photo)}
              onSettled={(ok) => settle(photo.id, ok, i)}
              eager={i < EAGER_COUNT}
              className={isSelected ? 'scale-90 rounded-lg' : 'group-hover:scale-105'}
            />
            <div className="absolute start-1.5 top-1.5 flex gap-1 sm:start-2 sm:top-2">
              {photo.face_status === 'pending' && (
                <span className="inline-flex items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                  <Loader2 size={11} className="animate-spin" /> <span className="hidden sm:inline">{t.photos.badgePending}</span>
                </span>
              )}
              {photo.face_status === 'failed' && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100/95 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  <AlertTriangle size={11} /> <span className="hidden sm:inline">{t.photos.badgeNotScanned}</span>
                </span>
              )}
              {photo.face_status === 'done' && photo.face_count > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white">
                  <Users size={11} /> {photo.face_count}
                </span>
              )}
            </div>
            {selection?.selecting && (
              <span
                className={cn(
                  'absolute end-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 sm:end-2 sm:top-2',
                  isSelected ? 'border-teal-500 bg-teal-500 text-white' : 'border-white bg-black/20',
                )}
              >
                {isSelected && <Check size={14} strokeWidth={3} />}
              </span>
            )}
            {text && (
              <div className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 pb-2 pt-6 text-start text-xs text-white">
                {text}
              </div>
            )}
          </button>
        );
      })}
    </div>
    </div>
    </div>
  );
}
