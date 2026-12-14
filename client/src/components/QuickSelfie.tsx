// src/components/QuickSelfie.tsx — one-tap face setup: take (or pick) a single
// selfie and enroll straight away. Used right after joining a group, where a
// multi-step setup would just be skipped. The full flow stays in Profile.
import { useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2 } from 'lucide-react';
import { FACE_CONSENT_VERSION, enrollMyFace } from '@/lib/faceRecognition';
import { useAuth } from '@/context/AuthContext';
import FaceConsent from '@/components/FaceConsent';
import { Button, ErrorBanner } from '@/components/ui';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';

export default function QuickSelfie({ onEnrolled }: { onEnrolled: (linkedPhotos: number) => void }) {
  const { profile, refreshProfile } = useAuth();
  const { t } = useI18n();
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

  if (!profile?.face_consent_at || profile.face_consent_version !== FACE_CONSENT_VERSION) return <FaceConsent />;

  const enroll = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    const res = await enrollMyFace([file]); // only the face profile is kept, not the photo
    setBusy(false);
    if (res.error) return setError(res.error);
    await refreshProfile();
    onEnrolled(res.data.linkedPhotos);
  };

  const input = (ref: React.RefObject<HTMLInputElement | null>, capture: boolean) => (
    <input
      ref={ref}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      // Opens the front camera directly on phones (and in the app); ignored on desktop.
      capture={capture ? 'user' : undefined}
      className="hidden"
      onChange={(e) => {
        void enroll(e.target.files?.[0]);
        e.target.value = '';
      }}
    />
  );

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">{t.quickSelfie.hint}</p>
      <ErrorBanner error={error} />
      {busy ? (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-600" role="status">
          <Loader2 size={18} className="animate-spin" /> {t.quickSelfie.working}
        </div>
      ) : (
        <>
          <Button className="w-full py-3.5 text-base" onClick={() => cameraRef.current?.click()}>
            <Camera size={18} /> {error ? t.quickSelfie.retry : t.quickSelfie.take}
          </Button>
          <Button variant="secondary" className="w-full py-3" onClick={() => galleryRef.current?.click()}>
            <ImagePlus size={16} /> {t.quickSelfie.choose}
          </Button>
        </>
      )}
      {input(cameraRef, true)}
      {input(galleryRef, false)}
      <p className="text-xs text-slate-500">{t.face.privacyNote}</p>
    </div>
  );
}
