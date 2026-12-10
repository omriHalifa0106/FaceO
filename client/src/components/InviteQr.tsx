// src/components/InviteQr.tsx — the invite link as a QR code, generated on the
// device (no third-party service sees the invite token). Full-screen mode is
// for holding the phone up at an event: big code, screen kept awake.
import { useEffect, useState } from 'react';
import { Download, Maximize2, X } from 'lucide-react';
import QRCode from 'qrcode';
import { isNativeApp, saveImageToGallery } from '@/lib/native';
import { useBackHandler } from '@/hooks/useBackHandler';
import { Button, ErrorBanner, SuccessBanner } from '@/components/ui';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';

const PNG_SIZE = 1024; // crisp when printed on a poster/table card

export default function InviteQr({ url, groupName }: { url: string; groupName: string }) {
  const { t } = useI18n();
  const [svg, setSvg] = useState<string | null>(null);
  const [fullScreen, setFullScreen] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [saved, setSaved] = useState(false);
  useBackHandler(fullScreen, () => setFullScreen(false));

  useEffect(() => {
    let cancelled = false;
    // Error correction 'M' survives a slightly blurry or partly covered print.
    void QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 }).then((s) => !cancelled && setSvg(s));
    return () => {
      cancelled = true;
    };
  }, [url]);

  // Keep the screen on while the code is shown full screen (where supported).
  useEffect(() => {
    if (!fullScreen || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    void navigator.wakeLock.request('screen').then((l) => (lock = l)).catch(() => {});
    return () => void lock?.release().catch(() => {});
  }, [fullScreen]);

  const save = async () => {
    setError(null);
    setSaved(false);
    const dataUrl = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: PNG_SIZE });
    const fileName = `${groupName || 'FaceO'} - QR`;
    if (isNativeApp) {
      const res = await saveImageToGallery(dataUrl, fileName.replace(/[\\/:*?"<>|]/g, '_'));
      if (res.error) return setError(res.error);
      setSaved(true);
      return;
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${fileName}.png`;
    a.click();
  };

  const code = (className: string) =>
    svg ? (
      // Generated locally from our own URL by the qrcode library: safe to inline.
      <div className={className} role="img" aria-label={t.invite.qrAlt} dangerouslySetInnerHTML={{ __html: svg }} />
    ) : (
      <div className={`${className} animate-pulse rounded-xl bg-slate-100`} />
    );

  return (
    <div className="space-y-4">
      <div className="flex justify-center">{code('w-60 max-w-full [&>svg]:h-auto [&>svg]:w-full')}</div>
      <p className="text-center text-sm text-slate-500">{t.invite.qrHint}</p>
      <ErrorBanner error={error} />
      {saved && <SuccessBanner>{t.invite.qrSaved}</SuccessBanner>}
      <div className="grid grid-cols-2 gap-2">
        <Button className="py-3" onClick={() => setFullScreen(true)}>
          <Maximize2 size={16} /> {t.invite.qrFullScreen}
        </Button>
        <Button variant="secondary" className="py-3" onClick={() => void save()}>
          <Download size={16} /> {t.invite.qrSave}
        </Button>
      </div>

      {fullScreen && (
        <div
          className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-6 bg-white p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))]"
          onClick={() => setFullScreen(false)}
        >
          <p className="text-center text-2xl font-bold text-slate-900">{t.invite.qrScanToJoin(groupName)}</p>
          {code('w-[min(85vw,70vh)] [&>svg]:h-auto [&>svg]:w-full')}
          <p className="text-lg font-bold text-slate-900" dir="ltr">
            Face<span className="text-teal-500">O</span>
          </p>
          <button
            className="absolute end-4 top-[max(1rem,env(safe-area-inset-top))] flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label={t.common.close}
          >
            <X size={22} />
          </button>
        </div>
      )}
    </div>
  );
}
