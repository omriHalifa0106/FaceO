// src/components/UploadPanel.tsx — multi-file upload with per-file progress + face scan
import { useRef, useState, type DragEvent } from 'react';
import { CheckCircle2, HardDrive, ImagePlus, Link2, Loader2, ScanFace, XCircle } from 'lucide-react';
import { ACCEPTED_IMAGE_TYPES, fileSource, uploadPhotos, type UploadProgress, type UploadSource } from '@/lib/storage';
import { enqueuePhoto } from '@/lib/backgroundProcessing';
import { HAS_DRIVE_IMPORT } from '@/lib/googleDrive';
import { Button, cn } from '@/components/ui';
import DriveImport from '@/components/DriveImport';
import type { UUID } from '@/types';
import { useI18n } from '@/i18n/I18nProvider';


export interface UploadSummary {
  uploaded: number;
  failed: number;
}

export default function UploadPanel({ groupId, onUploaded }: { groupId: UUID; onUploaded?: (summary: UploadSummary) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [items, setItems] = useState<UploadProgress[]>([]);
  const [running, setRunning] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [scanFaces, setScanFaces] = useState(true);
  const [mode, setMode] = useState<'device' | 'drive'>('device');
  const { t, translateError } = useI18n();

  const start = async (sources: UploadSource[]) => {
    if (!sources.length || running) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setItems(sources.map((src, index) => ({ index, name: src.name, stage: 'queued', percent: 0 })));

    const results = await uploadPhotos(groupId, sources, {
      signal: controller.signal,
      onProgress: (p) => setItems((prev) => prev.map((it) => (it.index === p.index ? p : it))),
      // Thumbnail + face scan run in the app-wide background queue, so the
      // upload finishes (and the photos show) without waiting for them.
      // Always render the thumbnail; detect faces only if the box is ticked.
      afterSave: async (photo, file) => enqueuePhoto(photo, file, { skipFaces: !scanFaces }),
    });

    setRunning(false);
    abortRef.current = null;
    onUploaded?.({
      uploaded: results.filter((r) => r.stage === 'done').length,
      failed: results.filter((r) => r.stage === 'error').length,
    });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void start(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/')).map(fileSource));
  };

  const done = items.filter((i) => i.stage === 'done').length;
  const failed = items.filter((i) => i.stage === 'error').length;
  const overall = items.length ? Math.round(items.reduce((s, i) => s + (i.stage === 'error' ? 100 : i.percent), 0) / items.length) : 0;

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
              disabled={running}
              onClick={() => setMode(m)}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 transition disabled:cursor-not-allowed',
                mode === m ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-600 hover:text-slate-800',
              )}
            >
              <Icon size={16} className="shrink-0" /> <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
      )}

      {mode === 'drive' && HAS_DRIVE_IMPORT ? (
        <DriveImport groupId={groupId} disabled={running} onImport={(sources) => void start(sources)} />
      ) : (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => !running && inputRef.current?.click()}
        className={cn(
          'flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition',
          dragging ? 'border-teal-500 bg-teal-50' : 'border-slate-300 bg-white hover:border-teal-400',
          running && 'cursor-not-allowed opacity-60',
        )}
      >
        <ImagePlus className="mb-2 text-teal-500" size={36} />
        <p className="font-semibold text-slate-700">{t.upload.dropTitle}</p>
        <p className="mt-1 text-xs text-slate-500">{t.upload.dropHint}</p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPTED_IMAGE_TYPES.join(',')}
          className="hidden"
          onChange={(e) => {
            void start(Array.from(e.target.files ?? []).map(fileSource));
            e.target.value = '';
          }}
        />
      </div>
      )}

      <label className="flex items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" checked={scanFaces} disabled={running} onChange={(e) => setScanFaces(e.target.checked)} />
        <ScanFace size={16} /> {t.upload.scanFaces}
      </label>

      {items.length > 0 && (
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between text-sm">
            <span className="font-medium text-slate-700">
              {t.upload.progress(done, items.length, failed)}
            </span>
            {running && (
              <Button variant="ghost" onClick={() => abortRef.current?.abort()} className="py-1 text-red-600">
                {t.common.cancel}
              </Button>
            )}
          </div>
          <div className="mb-4 h-2 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full bg-teal-500 transition-all" style={{ width: `${overall}%` }} />
          </div>
          <ul className="max-h-72 space-y-2 overflow-y-auto pe-1">
            {items.map((it) => (
              <li key={it.index} className="flex items-center gap-3 text-sm">
                {it.stage === 'done' ? (
                  <CheckCircle2 size={17} className="shrink-0 text-teal-500" />
                ) : it.stage === 'error' ? (
                  <XCircle size={17} className="shrink-0 text-red-500" />
                ) : (
                  <Loader2 size={17} className="shrink-0 animate-spin text-slate-400" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex justify-between gap-2">
                    <span className="truncate text-slate-700">{it.name}</span>
                    <span className={cn('shrink-0 text-xs', it.stage === 'error' ? 'text-red-600' : 'text-slate-500')}>
                      {it.stage === 'uploading' ? `${it.percent}%` : t.upload.stages[it.stage]}
                    </span>
                  </div>
                  {it.error && <p className="truncate text-xs text-red-600">{translateError(it.error.message)}</p>}
                  {it.stage === 'uploading' && (
                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full bg-teal-400" style={{ width: `${it.percent}%` }} />
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
