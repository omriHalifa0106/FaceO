// src/components/DownloadPhotosButton.tsx — a whole list of photos: as a ZIP, or on
// phones straight to the gallery. Every step starts from its own tap on purpose:
// the save dialog and the share sheet both need a fresh user gesture.
import { Download, ImageDown } from 'lucide-react';
import { canStreamToDisk, formatBytes, type DownloadablePhoto } from '@/lib/download';
import { useDownloadDialog } from '@/hooks/useDownloadDialog';
import { isNativeApp } from '@/lib/native';
import { savePhotos, savesToPhone } from '@/lib/savePhotos';
import { useI18n } from '@/i18n/I18nProvider';
import { Button, ErrorBanner, Modal, SuccessBanner } from '@/components/ui';
import GuestSavePrompt from '@/components/GuestSavePrompt';
import type { Result } from '@/lib/result';

export function DownloadDialog({ dialog }: { dialog: ReturnType<typeof useDownloadDialog> }) {
  const { t } = useI18n();
  const { state } = dialog;
  const totalBytes = (photos: DownloadablePhoto[]) => photos.reduce((sum, p) => sum + (Number(p.size_bytes) || 0), 0);

  return (
    <Modal open={state.step !== 'idle' && state.step !== 'listing'} onClose={dialog.close} title={t.download.title}>
      <div className="space-y-4">
        {state.step === 'ready' && (
          <>
            <p className="text-lg font-semibold text-slate-900">
              {t.download.summary(state.photos.length, formatBytes(totalBytes(state.photos)))}
            </p>
            <p className="text-sm text-slate-500">
              {savesToPhone ? t.download.galleryNote : canStreamToDisk() ? t.download.streamNote : t.download.memoryNote}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              {savesToPhone && (
                <Button
                  className="py-3"
                  onClick={() => {
                    savePhotos(state.photos); // progress and result: <SaveStatus>
                    dialog.close();
                  }}
                >
                  <ImageDown size={16} /> {t.save.toGallery}
                </Button>
              )}
              {/* The app's WebView can't download files. */}
              {!isNativeApp && (
                <Button className="py-3" variant={savesToPhone ? 'secondary' : 'primary'} onClick={() => void dialog.startZip(state.photos)}>
                  <Download size={16} /> {t.download.start}
                </Button>
              )}
              <Button variant="ghost" onClick={dialog.close}>
                {t.common.cancel}
              </Button>
            </div>
          </>
        )}

        {state.step === 'downloading' && (
          <>
            <p className="text-sm font-medium text-slate-700">
              {t.download.progress(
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
