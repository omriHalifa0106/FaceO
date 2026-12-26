// src/hooks/useDownloadDialog.ts — state machine behind <DownloadDialog>.
import { useRef, useState } from 'react';
import { chooseSaveTarget, writePhotosZip, type DownloadablePhoto, type DownloadProgress } from '@/lib/download';
import { useI18n } from '@/i18n/I18nProvider';
import type { AppError, Result } from '@/lib/result';

export type DownloadDialogState =
  | { step: 'idle' }
  | { step: 'listing' }
  | { step: 'ready'; photos: DownloadablePhoto[] }
  | { step: 'downloading'; photos: DownloadablePhoto[]; progress: DownloadProgress }
  | { step: 'finished'; message: string; tone: 'ok' | 'info' }
  | { step: 'error'; error: AppError };

/**
 * Controller for the download dialog. `open(load)` lists the photos first
 * (count + size), then the dialog offers saving to the gallery (phones) or a ZIP.
 */
export function useDownloadDialog(zipName: string) {
  const { t } = useI18n();
  const [state, setState] = useState<DownloadDialogState>({ step: 'idle' });
  const abortRef = useRef<AbortController | null>(null);

  const open = async (load: () => Promise<Result<DownloadablePhoto[]>>) => {
    setState({ step: 'listing' });
    const res = await load();
    if (res.error) setState({ step: 'error', error: res.error });
    else if (res.data.length === 0) setState({ step: 'finished', message: t.download.none, tone: 'info' });
    else setState({ step: 'ready', photos: res.data });
  };

  const startZip = async (photos: DownloadablePhoto[]) => {
    // Straight from the click: the save dialog requires user activation.
    const target = await chooseSaveTarget(zipName);
    if (!target) return; // user closed the save dialog
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ step: 'downloading', photos, progress: { done: 0, failed: 0, total: photos.length } });

    const res = await writePhotosZip(target, photos, {
      signal: controller.signal,
      onProgress: (progress) => setState((s) => (s.step === 'downloading' ? { ...s, progress } : s)),
    });
    abortRef.current = null;
    if (controller.signal.aborted) setState({ step: 'finished', message: t.download.cancelled, tone: 'info' });
    else if (res.error) setState({ step: 'error', error: res.error });
    else setState({ step: 'finished', message: t.download.finished(res.data.done, res.data.failed), tone: 'ok' });
  };

  const close = () => {
    abortRef.current?.abort();
    setState({ step: 'idle' });
  };

  return { state, open, startZip, close, abort: () => abortRef.current?.abort() };
}
