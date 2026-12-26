// src/components/QuickSelfie.tsx — one-tap face setup: take (or pick) a single
// selfie and enroll straight away. Used right after joining a group, where a
// multi-step setup would just be skipped. The full flow stays in Profile.
import { useId, useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2 } from 'lucide-react';
import { FACE_CONSENT_VERSION, enrollMyFace } from '@/lib/faceRecognition';
import { useAuth } from '@/context/AuthContext';
import { uploadAvatar } from '@/lib/storage';
import SelfieCamera from '@/components/SelfieCamera';
import FaceConsent from '@/components/FaceConsent';
import { Button, ErrorBanner } from '@/components/ui';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';

/** A computer has no camera app behind <input capture>: use the webcam there. */
const usesWebcam = () => !!navigator.mediaDevices?.getUserMedia && window.matchMedia('(pointer: fine)').matches;

export default function QuickSelfie({
  onEnrolled,
  offerAvatar = false,
}: {
  onEnrolled: (linkedPhotos: number, avatarFailed: boolean) => void;
  /** Offer (unticked) to also use this photo as the profile picture others see. Never done without asking. */
  offerAvatar?: boolean;
}) {
  const { profile, refreshProfile } = useAuth();
  const [asAvatar, setAsAvatar] = useState(false);
  const [webcam, setWebcam] = useState(false);
  const avatarHint = useId();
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
    if (res.error) {
      setBusy(false);
      return setError(res.error);
    }
    // A separate upload the person asked for; failing doesn't undo the face profile.
    const avatar = offerAvatar && asAvatar ? await uploadAvatar(file) : null;
    // Before the refresh: a page may leave on its own once the profile has a face.
    onEnrolled(res.data.linkedPhotos, !!avatar?.error);
    setBusy(false);
    await refreshProfile();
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
      {offerAvatar && !busy && (
        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 text-sm text-slate-700">
          <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={asAvatar} onChange={(e) => setAsAvatar(e.target.checked)} aria-describedby={avatarHint} />
          <span>
            {t.quickSelfie.asAvatar}
            <span id={avatarHint} className="block text-xs text-slate-500">{t.quickSelfie.asAvatarHint}</span>
          </span>
        </label>
      )}
      {webcam && !busy ? (
        <SelfieCamera
          onPhoto={(photo) => {
            setWebcam(false);
            void enroll(photo);
          }}
          onClose={() => setWebcam(false)}
          onError={() => {
            setWebcam(false);
            setError({ message: t.face.cameraError, code: null });
          }}
        />
      ) : busy ? (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-600" role="status">
          <Loader2 size={18} className="animate-spin" /> {t.quickSelfie.working}
        </div>
      ) : (
        <>
          <Button className="w-full py-3.5 text-base" onClick={() => (usesWebcam() ? setWebcam(true) : cameraRef.current?.click())}>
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
