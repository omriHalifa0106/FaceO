// src/components/PhotoGrid.tsx — responsive photo grid with status badges and
// optional multi-select (long-press a photo, or a "Select" button, to start).
import { useRef, useState } from 'react';
import { AlertTriangle, Check, Loader2, Users } from 'lucide-react';
import { r2PublicUrl } from '@/lib/supabaseClient';
import type { Photo } from '@/types';
import { useI18n } from '@/i18n/I18nProvider';
import { cn } from '@/components/ui';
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

/**
 * One grid image: fades in when decoded over a neutral, fixed-size tile (the
 * tile is aspect-square, so nothing moves). Thumbnail when there is one; if
 * it's missing in storage, the original once, at low priority (it is large).
 */
function GridImage({ thumb, original, eager, className }: { thumb: string | null; original: string | null; eager: boolean; className?: string }) {
  const [loaded, setLoaded] = useState(false);
  const src = thumb ?? original;
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      width={THUMB_SIDE}
      height={THUMB_SIDE}
      loading={eager ? 'eager' : 'lazy'}
      fetchPriority={eager && thumb ? 'high' : thumb ? 'auto' : 'low'}
      decoding="async"
      draggable={false}
      onLoad={() => setLoaded(true)}
      onError={(e) => {
        const img = e.currentTarget;
        if (original && img.src !== original) img.src = original;
      }}
      className={cn('h-full w-full object-cover transition duration-300', loaded ? 'opacity-100' : 'opacity-0', className)}
    />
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

  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  return (
    <div className="grid grid-cols-3 gap-1 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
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
              key={photo.id}
              thumb={thumb}
              original={original}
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
  );
}
