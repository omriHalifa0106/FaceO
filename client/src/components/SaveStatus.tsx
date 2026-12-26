// src/components/SaveStatus.tsx — how saving photos is going, over whatever is on
// screen (photo viewer, selection bar): progress, confirmation, or what to do now.
import { useEffect } from 'react';
import { AlertTriangle, Check, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react';
import GuestSavePrompt from '@/components/GuestSavePrompt';
import { Button, cn } from '@/components/ui';
import { useAuth } from '@/context/AuthContext';
import { useSave } from '@/hooks/useSave';
import { useI18n } from '@/i18n/I18nProvider';
import type { DownloadablePhoto } from '@/lib/download';
import { isNativeApp } from '@/lib/native';
import { cancelSave, dismissSave, openShareSheet, savePhotos, savesToPhone } from '@/lib/savePhotos';
import { r2PublicUrl } from '@/lib/supabaseClient';

/** A confirmation leaves by itself; anything that needs a decision stays. */
const DISMISS_MS = 6000;

async function openOriginal(photo: DownloadablePhoto) {
  const url = r2PublicUrl(photo.storage_key);
  if (!url) return;
  if (isNativeApp) await (await import('@capacitor/browser')).Browser.open({ url });
  else window.open(url, '_blank', 'noopener');
}

export default function SaveStatus() {
  const save = useSave();
  const { isGuest } = useAuth();
  const { t } = useI18n();

  const leaves = save.step === 'saved' && save.failed.length === 0 && !isGuest;
  useEffect(() => {
    if (!leaves) return;
    const timer = setTimeout(dismissSave, DISMISS_MS);
    return () => clearTimeout(timer);
  }, [leaves, save]);

  if (save.step === 'idle') return null;
  const bad = save.step === 'error';

  let title: string;
  let detail: string | null = null;
  if (save.step === 'saving') {
    title = (save.method === 'share' ? t.save.preparing : t.save.saving)(save.done, save.total);
    if (save.method === 'share') detail = t.save.shareHint;
    else if (save.method === 'download' && save.total > 1) detail = t.save.allowMany;
  } else if (save.step === 'tap') {
    title = save.dismissed ? t.save.dismissed : t.save.ready(save.files.length);
    detail = save.left > 0 ? `${t.save.shareHint} ${t.save.moreAfter(save.left)}` : t.save.shareHint;
  } else if (save.step === 'saved') {
    title = save.cancelled
      ? t.save.cancelled(save.count)
      : save.method === 'gallery'
        ? t.save.savedToGallery(save.count)
        : save.method === 'share'
          ? t.save.shared(save.count)
          : t.save.downloaded(save.count);
    if (save.failed.length) detail = t.save.someFailed(save.failed.length);
    else if (save.method === 'share') detail = t.save.sharedWhere;
    else if (save.method === 'download') {
      // A browser that blocked them says nothing to the page.
      detail = [savesToPhone && t.save.downloadedWhere, save.count > 1 && t.save.missing].filter(Boolean).join(' ') || null;
    }
  } else {
    title = save.reason === 'permission' ? t.save.noPermission : save.reason === 'in-app-browser' ? t.save.inAppBrowser : t.save.failed;
    detail = save.reason === 'permission' ? t.save.noPermissionHelp : save.reason === 'in-app-browser' ? t.save.inAppBrowserHelp : t.save.failedHelp;
  }

  return (
    <div
      role={bad ? 'alert' : 'status'}
      className={cn(
        'fixed inset-x-3 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-[60] mx-auto max-w-md rounded-2xl border bg-white p-4 shadow-2xl',
        bad ? 'border-red-200' : 'border-slate-200',
      )}
    >
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
            bad ? 'bg-red-100 text-red-700' : 'bg-teal-100 text-teal-800',
          )}
        >
          {save.step === 'saving' ? <Loader2 size={18} className="animate-spin" /> : bad ? <AlertTriangle size={18} /> : <Check size={18} strokeWidth={3} />}
        </span>
        <div className="min-w-0 flex-1 pt-1">
          <p className="text-sm font-semibold text-slate-900">{title}</p>
          {detail && <p className="mt-0.5 text-sm text-slate-600">{detail}</p>}
        </div>
        <button
          type="button"
          onClick={save.step === 'saving' ? cancelSave : dismissSave}
          aria-label={save.step === 'saving' ? t.common.cancel : t.common.close}
          className="-me-2 -mt-1.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100"
        >
          <X size={18} />
        </button>
      </div>

      {save.step === 'saving' && save.total > 1 && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100">
          <div className="h-full bg-teal-500 transition-all" style={{ width: `${(save.done / save.total) * 100}%` }} />
        </div>
      )}
      {save.step === 'tap' && (
        <Button className="mt-3 w-full py-3" onClick={() => void openShareSheet()}>
          {t.save.openSheet(save.files.length)}
        </Button>
      )}
      {save.step === 'saved' && save.failed.length > 0 && (
        <Button variant="secondary" className="mt-3 min-h-11 w-full" onClick={() => savePhotos(save.failed, save.method)}>
          <RefreshCw size={15} /> {t.save.retryFailed}
        </Button>
      )}
      {save.step === 'error' && (
        <div className="mt-3 flex flex-wrap gap-2">
          {save.reason !== 'in-app-browser' && (
            <Button className="min-h-11 flex-1" onClick={() => savePhotos(save.photos, save.method)}>
              <RefreshCw size={15} /> {t.common.retry}
            </Button>
          )}
          {save.method === 'share' && (
            <Button variant="secondary" className="min-h-11 flex-1" onClick={() => savePhotos(save.photos, 'download')}>
              {t.save.regularDownload}
            </Button>
          )}
          {save.method !== 'share' && save.photos.length === 1 && (
            <Button variant="secondary" className="min-h-11 flex-1" onClick={() => void openOriginal(save.photos[0])}>
              <ExternalLink size={15} /> {t.save.openOriginal}
            </Button>
          )}
        </div>
      )}
      {save.step === 'saved' && !save.cancelled && isGuest && <div className="mt-3"><GuestSavePrompt /></div>}
    </div>
  );
}
