// src/components/DownloadPhotosButton.tsx — download photos as a ZIP, or on phones
// save them straight to the gallery through the share sheet.
// Every save step starts from its own tap on purpose: the save dialog and the
// share sheet both need a fresh user gesture.
import { Download, Smartphone } from 'lucide-react';
import { MAX_SHARE_FILES, canSharePhotoFiles, canStreamToDisk, formatBytes, type DownloadablePhoto } from '@/lib/download';
import { useDownloadDialog } from '@/hooks/useDownloadDialog';
import { isNativeApp } from '@/lib/native';
import { useI18n } from '@/i18n/I18nProvider';
import { Button, ErrorBanner, Modal, SuccessBanner } from '@/components/ui';
import GuestSavePrompt from '@/components/GuestSavePrompt';
import type { Result } from '@/lib/result';

export function DownloadDialog({ dialog }: { dialog: ReturnType<typeof useDownloadDialog> }) {
  const { t } = useI18n();
  const { state } = dialog;
  const totalBytes = (photos: DownloadablePhoto[]) => photos.reduce((sum, p) => sum + (Number(p.size_bytes) || 0), 0);
  const shareable = canSharePhotoFiles();

  return (
    <Modal open={state.step !== 'idle' && state.step !== 'listing'} onClose={dialog.close} title={t.download.title}>
      <div className="space-y-4">
        {state.step === 'ready' && (
          <>
            <p className="text-lg font-semibold text-slate-900">
              {t.download.summary(state.photos.length, formatBytes(totalBytes(state.photos)))}
            </p>
            {isNativeApp ? (
              <p className="text-sm text-slate-500">{t.download.galleryNote}</p>
            ) : shareable && state.photos.length <= MAX_SHARE_FILES ? (
              <p className="text-sm text-slate-500">{t.download.shareNote}</p>
            ) : shareable ? (
              <p className="text-sm text-slate-500">{t.download.tooManyToShare(MAX_SHARE_FILES)}</p>
            ) : (
              <p className="text-sm text-slate-500">{canStreamToDisk() ? t.download.streamNote : t.download.memoryNote}</p>
            )}
            {isNativeApp ? (
              <div className="flex flex-col gap-2">
                <Button className="py-3" onClick={() => void dialog.startGallery(state.photos)}>
                  <Smartphone size={16} /> {t.download.saveToGallery}
                </Button>
                <Button variant="ghost" onClick={dialog.close}>
                  {t.common.cancel}
                </Button>
              </div>
            ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              {shareable && state.photos.length <= MAX_SHARE_FILES && (
                <Button className="py-3" onClick={() => void dialog.prepareShare(state.photos)}>
                  <Smartphone size={16} /> {t.download.saveToPhone}
                </Button>
              )}
              <Button
                className="py-3"
                variant={shareable && state.photos.length <= MAX_SHARE_FILES ? 'secondary' : 'primary'}
                onClick={() => void dialog.startZip(state.photos)}
              >
                <Download size={16} /> {t.download.start}
              </Button>
              <Button variant="ghost" onClick={dialog.close}>
                {t.common.cancel}
              </Button>
            </div>
            )}
          </>
        )}

        {state.step === 'downloading' && (
          <>
            <p className="text-sm font-medium text-slate-700">
              {(state.mode === 'share' ? t.download.preparing : state.mode === 'gallery' ? t.download.saving : t.download.progress)(
                state.progress.done + state.progress.failed,
                state.progress.total,
              )}
            </p>
            <div className="h-2 overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full bg-teal-500 transition-all"
                style={{ width: `${((state.progress.done + state.progress.failed) / Math.max(1, state.progress.total)) * 100}%` }}
              />
            </div>
            <Button variant="ghost" className="text-red-600 hover:bg-red-50" onClick={dialog.abort}>
              {t.common.cancel}
            </Button>
          </>
        )}

        {state.step === 'share-ready' && (
          <>
            <p className="text-sm text-slate-600">{t.download.shareReady(state.files.length, state.failed)}</p>
            <Button className="w-full py-3" onClick={() => void dialog.share(state.files, state.failed)}>
              <Smartphone size={16} /> {t.download.openShare(state.files.length)}
            </Button>
          </>
        )}

        {state.step === 'finished' &&
          (state.tone === 'ok' ? <SuccessBanner>{state.message}</SuccessBanner> : <p className="text-sm text-slate-600">{state.message}</p>)}
        {/* A guest just saved photos: the moment to offer keeping them in an account. */}
        {state.step === 'finished' && state.tone === 'ok' && <GuestSavePrompt />}
        {state.step === 'error' && <ErrorBanner error={state.error} />}
      </div>
    </Modal>
  );
}

export default function DownloadPhotosButton({
  load,
  zipName,
  label,
  variant = 'secondary',
  className,
  disabled = false,
}: {
  load: () => Promise<Result<DownloadablePhoto[]>>;
  zipName: string;
  label: string;
  variant?: 'primary' | 'secondary';
  className?: string;
  disabled?: boolean;
}) {
  const dialog = useDownloadDialog(zipName);
  return (
    <>
      <Button variant={variant} className={className} disabled={disabled} onClick={() => void dialog.open(load)} loading={dialog.state.step === 'listing'}>
        <Download size={16} /> {label}
      </Button>
      <DownloadDialog dialog={dialog} />
    </>
  );
}
