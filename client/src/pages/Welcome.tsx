// src/pages/Welcome.tsx — the optional last step of creating an account: a selfie,
// so FaceO can find the person's photos. Skipping is always one tap away, and
// the same thing can be done later in the profile.
import { useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import AuthShell from '@/components/AuthShell';
import QuickSelfie from '@/components/QuickSelfie';
import { Button, Spinner } from '@/components/ui';
import { inAppPath } from '@/lib/signupPath';
import { useI18n } from '@/i18n/I18nProvider';

export default function Welcome() {
  const { isAuthenticated, isLoadingAuth, isGuest, profile, authError } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = inAppPath(params.get('next'));
  const [result, setResult] = useState<{ linkedPhotos: number; avatarFailed: boolean } | null>(null);

  if (isLoadingAuth) return <Spinner />;
  // An expired confirmation link lands here signed out.
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: next }} />;
  if (isGuest) return <Navigate to="/me/photos" replace />;
  if (!profile && !authError) return <Spinner />;
  if (profile?.face_enrolled_at && !result) return <Navigate to={next} replace />;

  const go = () => navigate(next, { replace: true });

  if (result) {
    return (
      <AuthShell title={t.welcome.doneTitle}>
        <div className="space-y-4 text-center" role="status">
          <CheckCircle2 size={44} className="mx-auto text-teal-500" />
          <p className="text-sm text-slate-600">{t.face.saved(result.linkedPhotos)}</p>
          {result.avatarFailed && <p className="text-sm text-amber-800">{t.welcome.avatarFailed}</p>}
          <Button className="w-full py-3" onClick={go}>{t.welcome.continue}</Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={t.welcome.title} subtitle={t.welcome.why}>
      {/* On top: the consent text below is long, and skipping must not need scrolling on a phone. */}
      <Button variant="secondary" className="-mt-2 mb-5 min-h-11 w-full" onClick={go}>{t.welcome.skip}</Button>
      <QuickSelfie offerAvatar onEnrolled={(linkedPhotos, avatarFailed) => setResult({ linkedPhotos, avatarFailed })} />
      <p className="mt-4 text-center text-xs text-slate-500">{t.welcome.later}</p>
    </AuthShell>
  );
}
