// src/hooks/useDownloadDialog.ts — state machine behind <DownloadDialog>.
import { useRef, useState } from 'react';
import { chooseSaveTarget, prepareShareFiles, shareFiles, writePhotosZip, type DownloadablePhoto, type DownloadProgress } from '@/lib/download';
import { saveToGallery } from '@/lib/native';
import { useI18n } from '@/i18n/I18nProvider';
import type { AppError, Result } from '@/lib/result';

export type DownloadDialogState =
  | { step: 'idle' }
  | { step: 'listing' }
  | { step: 'ready'; photos: DownloadablePhoto[] }
  | { step: 'downloading'; photos: DownloadablePhoto[]; progress: DownloadProgress; mode: 'zip' | 'share' | 'gallery' }
  | { step: 'share-ready'; files: File[]; failed: number }
  | { step: 'finished'; message: string; tone: 'ok' | 'info' }
  | { step: 'error'; error: AppError };

/**
 * Controller for the download dialog. `open(load)` lists the photos first
 * (count + size), then the dialog offers "Save to phone" / "Download ZIP".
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
    setState({ step: 'downloading', photos, progress: { done: 0, failed: 0, total: photos.length }, mode: 'zip' });

    const res = await writePhotosZip(target, photos, {
      signal: controller.signal,
      onProgress: (progress) => setState((s) => (s.step === 'downloading' ? { ...s, progress } : s)),
    });
    abortRef.current = null;
    if (controller.signal.aborted) setState({ step: 'finished', message: t.download.cancelled, tone: 'info' });
    else if (res.error) setState({ step: 'error', error: res.error });
    else setState({ step: 'finished', message: t.download.finished(res.data.done, res.data.failed), tone: 'ok' });
  };

  const prepareShare = async (photos: DownloadablePhoto[]) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ step: 'downloading', photos, progress: { done: 0, failed: 0, total: photos.length }, mode: 'share' });
    let failed = 0;
    const res = await prepareShareFiles(photos, {
      signal: controller.signal,
      onProgress: (progress) => {
        failed = progress.failed;
        setState((s) => (s.step === 'downloading' ? { ...s, progress } : s));
      },
    });
    abortRef.current = null;
    if (controller.signal.aborted) setState({ step: 'finished', message: t.download.cancelled, tone: 'info' });
    else if (res.error) setState({ step: 'error', error: res.error });
    else setState({ step: 'share-ready', files: res.data, failed });
  };

  const share = async (files: File[], failed: number) => {
    try {
      if (await shareFiles(files)) setState({ step: 'finished', message: t.download.shared(files.length, failed), tone: 'ok' });
    } catch (err) {
      setState({ step: 'error', error: { message: (err as Error)?.message ?? String(err), code: null } });
    }
  };

  /** Native app: straight into the phone's gallery, any number of photos. */
  const startGallery = async (photos: DownloadablePhoto[]) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ step: 'downloading', photos, progress: { done: 0, failed: 0, total: photos.length }, mode: 'gallery' });
    const res = await saveToGallery(photos, {
      signal: controller.signal,
      onProgress: (progress) => setState((s) => (s.step === 'downloading' ? { ...s, progress } : s)),
    });
    abortRef.current = null;
    if (controller.signal.aborted) setState({ step: 'finished', message: t.download.cancelled, tone: 'info' });
    else if (res.error) setState({ step: 'error', error: res.error });
    else setState({ step: 'finished', message: t.download.savedToGallery(res.data.done, res.data.failed), tone: 'ok' });
  };

  const close = () => {
    abortRef.current?.abort();
    setState({ step: 'idle' });
  };

  return { state, open, startZip, startGallery, prepareShare, share, close, abort: () => abortRef.current?.abort() };
}
