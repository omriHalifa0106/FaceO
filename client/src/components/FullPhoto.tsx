// src/components/FullPhoto.tsx — one large photo: its thumbnail at the final size
// at once, the full photo on top when it arrives. Says so while loading, and
// offers another try when it fails. Give it key={url} so each photo starts fresh.
import { useEffect, useState, type ReactNode, type Ref } from 'react';
import { ImageOff, Loader2, RefreshCw } from 'lucide-react';
import SaveButton from '@/components/SaveButton';
import { Button, cn } from '@/components/ui';
import { r2PublicUrl } from '@/lib/supabaseClient';
import { useBackHandler } from '@/hooks/useBackHandler';
import { useI18n } from '@/i18n/I18nProvider';
import type { Photo } from '@/types';

export default function FullPhoto({
  url,
  thumbUrl,
  width,
  height,
  maxVh = 70,
  frameRef,
  onReady,
  children,
}: {
  url: string;
  thumbUrl: string | null;
  width?: number | null;
  height?: number | null;
  /** Height limit, in % of the screen. */
  maxVh?: number;
  /** The box that exactly covers the photo (face boxes are positioned in it). */
  frameRef?: Ref<HTMLDivElement>;
  onReady?: () => void;
  /** Drawn over the photo once it is on screen. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  // The stored size turned out wrong: let the image set its own.
  const [wrongSize, setWrongSize] = useState(false);
  const ratio = width && height && !wrongSize ? width / height : null;

  return (
    <div
      ref={frameRef}
      className={cn('relative select-none', !ratio && 'inline-block', !ratio && state !== 'ready' && !thumbUrl && 'h-64 w-64')}
      style={ratio ? { aspectRatio: ratio, width: `min(100%, ${maxVh * ratio}vh, ${width}px)` } : undefined}
    >
      {state !== 'ready' && thumbUrl && (
        <img
          src={thumbUrl}
          alt=""
          className={ratio ? 'absolute inset-0 h-full w-full object-contain blur-[1px]' : 'block max-w-full object-contain blur-[1px]'}
          style={ratio ? undefined : { height: `${maxVh}vh` }}
        />
      )}
      {state !== 'error' && (
        <img
          key={attempt}
          src={url}
          alt=""
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
            if (ratio && h && Math.abs(w / h / ratio - 1) > 0.03) setWrongSize(true);
            setState('ready');
            onReady?.();
          }}
          onError={() => setState('error')}
          className={cn(
            ratio ? 'absolute inset-0 h-full w-full object-contain' : 'block max-w-full',
            state !== 'ready' && (ratio ? 'opacity-0' : 'absolute opacity-0'),
          )}
          style={ratio ? undefined : { maxHeight: `${maxVh}vh` }}
        />
      )}
      {state === 'loading' && (
        <span className="absolute inset-x-0 bottom-3 flex justify-center" role="status">
          <span className="inline-flex items-center gap-2 rounded-full bg-black/65 px-3 py-1.5 text-xs font-medium text-white">
            <Loader2 size={14} className="animate-spin" /> {t.photos.loadingFull}
          </span>
        </span>
      )}
      {state === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/60 p-3 text-center text-sm text-white" role="alert">
          <ImageOff size={28} />
          {t.photos.fullFailed}
          <Button
            variant="secondary"
            onClick={(e) => {
              e.stopPropagation(); // previews close on any click
              setState('loading');
              setAttempt((n) => n + 1);
            }}
          >
            <RefreshCw size={15} /> {t.common.retry}
          </Button>
        </div>
      )}
      {state === 'ready' && children}
    </div>
  );
}

/** A photo over the whole screen; any tap or Escape closes it. */
export function PhotoPreview({ photo, onClose }: { photo: Photo; onClose: () => void }) {
  useBackHandler(true, onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const url = r2PublicUrl(photo.storage_key) ?? '';
  return (
    <div className="fixed inset-0 z-50 flex items-center flex-col gap-4 justify-center bg-black/80 p-4" onClick={onClose}>
      <FullPhoto key={url} url={url} thumbUrl={r2PublicUrl(photo.thumb_key)} width={photo.width} height={photo.height} maxVh={80} />
      <SaveButton photos={[photo]} className="min-h-12 px-6" />
    </div>
  );
}
