// src/components/UploadPanel.tsx — add photos to a group's upload and follow it.
// The upload itself belongs to lib/uploadQueue.ts: closing this panel doesn't stop it.
import { memo, useRef, useState, type DragEvent } from 'react';
import { CheckCircle2, Clock, HardDrive, ImagePlus, Link2, Loader2, RefreshCw, WifiOff, XCircle } from 'lucide-react';
import { ACCEPTED_IMAGE_TYPES, fileSource, type UploadSource } from '@/lib/storage';
import { addUploads, cancelUploads, dismissFailedUploads, retryFailedUploads, type UploadItem } from '@/lib/uploadQueue';
import { useUploadFinished, useUploads } from '@/hooks/useUploads';
import { HAS_DRIVE_IMPORT } from '@/lib/googleDrive';
import { Button, cn } from '@/components/ui';
import DriveImport from '@/components/DriveImport';
import type { UUID } from '@/types';
import { useI18n } from '@/i18n/I18nProvider';

export interface UploadSummary {
  uploaded: number;
  failed: number;
}

/** Failed first (they need attention), then what is moving, then waiting, then done. */
const ORDER: Record<UploadItem['stage'], number> = { error: 0, uploading: 1, saving: 1, queued: 2, done: 3 };

/** Memoised: with 200 photos only the few that changed re-render on each update. */
const Row = memo(function Row({ item }: { item: UploadItem }) {
  const { t, translateError } = useI18n();
  const percent = item.size ? Math.round((item.sent / item.size) * 100) : 0;
  const label = item.skipped
    ? t.upload.stages.skipped
    : item.stage === 'uploading'
      ? `${percent}%`
      : item.stage === 'queued' && item.attempts > 0
        ? t.upload.stages.retrying
        : t.upload.stages[item.stage];
  return (
    <li className="flex items-center gap-3 text-sm">
      {item.stage === 'done' ? (
        <CheckCircle2 size={17} className="shrink-0 text-teal-500" />
      ) : item.stage === 'error' ? (
        <XCircle size={17} className="shrink-0 text-red-500" />
      ) : item.stage === 'queued' ? (
        <Clock size={17} className="shrink-0 text-slate-400" />
      ) : (
        <Loader2 size={17} className="shrink-0 animate-spin text-slate-400" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex justify-between gap-2">
          <span className="truncate text-slate-700" dir="auto">{item.name}</span>
          <span className={cn('shrink-0 text-xs', item.stage === 'error' ? 'text-red-600' : 'text-slate-500')}>{label}</span>
        </div>
        {item.error && item.stage === 'error' && <p className="text-xs text-red-600">{translateError(item.error.message, item.error.code)}</p>}
        {item.stage === 'uploading' && (
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full bg-teal-400" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
    </li>
  );
});

export default function UploadPanel({ groupId, onUploaded }: { groupId: UUID; onUploaded?: (summary: UploadSummary) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [mode, setMode] = useState<'device' | 'drive'>('device');
  const uploads = useUploads(groupId);
  const { t } = useI18n();

  useUploadFinished(uploads, ({ total, done, failed }) => {
    if (total > 0) onUploaded?.({ uploaded: done, failed });
  });

  // Without this, picking 200 files and seeing "of 139" looks like lost photos.
  const [repeats, setRepeats] = useState(0);
  const start = (sources: UploadSource[]) => {
    setRepeats(0);
    void addUploads(groupId, sources).then(setRepeats);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    start(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/')).map(fileSource));
  };

  const { running, total, done, failed, skipped, retryable, needFile, percent, secondsLeft, offline } = uploads;
  const sorted = [...uploads.items].sort((a, b) => ORDER[a.stage] - ORDER[b.stage]);

  return (
    <div className="space-y-4">
      {HAS_DRIVE_IMPORT && (
        <div role="tablist" className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 text-sm font-medium">
          {(
            [
              ['device', HardDrive, t.upload.fromDevice],
              ['drive', Link2, t.upload.fromDrive],
            ] as const
          ).map(([m, Icon, label]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 transition',
                mode === m ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-600 hover:text-slate-800',
              )}
            >
              <Icon size={16} className="shrink-0" /> <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
      )}

      {mode === 'drive' && HAS_DRIVE_IMPORT ? (
        <DriveImport groupId={groupId} disabled={false} onImport={start} />
      ) : (
        <button
          type="button"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => inputRef.current?.click()}
          className={cn(
            'flex w-full cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 text-center transition',
            running ? 'py-4' : 'py-10',
            dragging ? 'border-teal-500 bg-teal-50' : 'border-slate-300 bg-white hover:border-teal-400',
          )}
        >
          <ImagePlus className="mb-2 text-teal-500" size={running ? 24 : 36} />
          <span className="font-semibold text-slate-700">{t.upload.dropTitle}</span>
          <span className="mt-1 text-xs text-slate-500">{running ? t.upload.addMore : t.upload.dropHint}</span>
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPTED_IMAGE_TYPES.join(',')}
        className="hidden"
        onChange={(e) => {
          start(Array.from(e.target.files ?? []).map(fileSource));
          e.target.value = '';
        }}
      />

      {total === 0 && <p className="text-xs text-slate-500">{t.upload.serverNote}</p>}

      {total > 0 && (
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
          <div className="mb-2 flex items-start justify-between gap-3 text-sm">
            <div role="status">
              <p className="font-medium text-slate-800">{t.upload.progress(done, total)}</p>
              {running && !offline && (
                <p className="text-xs text-slate-500">{secondsLeft === null ? t.upload.estimating : t.upload.timeLeft(secondsLeft)}</p>
              )}
            </div>
            {running && (
              <Button
                variant="ghost"
                onClick={() => window.confirm(t.upload.cancelConfirm) && cancelUploads(groupId)}
                className="min-h-11 shrink-0 py-1 text-red-600"
              >
                {t.common.cancel}
              </Button>
            )}
          </div>
          <div
            role="progressbar"
            aria-label={t.upload.statusLabel}
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mb-3 h-2 overflow-hidden rounded-full bg-slate-100"
          >
            <div className={cn('h-full transition-all', offline && running ? 'bg-amber-400' : 'bg-teal-500')} style={{ width: `${percent}%` }} />
          </div>
          {running && offline && (
            <p className="mb-3 flex items-start gap-2 text-sm text-amber-800" role="status">
              <WifiOff size={16} className="mt-0.5 shrink-0" /> {t.upload.offline}
            </p>
          )}
          {running && <p className="mb-3 text-xs text-slate-500">{uploads.safeToClose ? t.upload.canClose : t.upload.keepOpen}</p>}
          {skipped > 0 && <p className="mb-3 text-xs text-slate-500">{t.upload.skipped(skipped)}</p>}
          {repeats > 0 && <p className="mb-3 text-xs text-slate-500" role="status">{t.upload.repeats(repeats)}</p>}
          {failed > 0 && (
            <div className="mb-3 space-y-2 rounded-xl bg-red-50 p-3 text-sm text-red-800" role="alert">
              <p className="font-medium">{t.upload.failedCount(failed)}</p>
              {needFile > 0 && <p>{t.upload.pickAgain(needFile)}</p>}
              <div className="flex flex-wrap gap-2">
                {retryable > 0 && (
                  <Button onClick={() => retryFailedUploads(groupId)}>
                    <RefreshCw size={15} /> {t.upload.retryFailed(retryable)}
                  </Button>
                )}
                <Button variant="ghost" onClick={() => dismissFailedUploads(groupId)}>{t.upload.dismissFailed}</Button>
              </div>
            </div>
          )}
          <ul className="max-h-72 space-y-2 overflow-y-auto pe-1">
            {sorted.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
