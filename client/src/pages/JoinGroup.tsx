// src/pages/JoinGroup.tsx — /join/:token (invite link)
//
// Signed out: "Find my photos" signs in as a guest (anonymous, no account),
// joins and asks for a selfie. A guest only ever sees the photos they're in.
// "I have an account" / "Create an account" go through the usual pages and
// come back here.
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Calendar, ScanFace, Users } from 'lucide-react';
import { Group } from '@/api/entities';
import { useAuth } from '@/context/AuthContext';
import { useAsync } from '@/hooks/useAsync';
import AuthShell from '@/components/AuthShell';
import { useCaptcha } from '@/components/Captcha';
import GoogleButton from '@/components/GoogleButton';
import LegalNote from '@/components/LegalAgreement';
import QuickSelfie from '@/components/QuickSelfie';
import { Button, ErrorBanner, Field, Input, Spinner, formatDate } from '@/components/ui';
import { forgetGuestInvite, isRememberedGuestInvite, rememberGuestInvite } from '@/lib/guestInvite';
import { signInWithGoogle } from '@/lib/oauth';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';

export default function JoinGroup() {
  const { token = '' } = useParams();
  const { isAuthenticated, isLoadingAuth, isGuest, profile, signInAsGuest, updateProfile } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  // Set after joining when the user has no face profile yet: offer a selfie first.
  const [joinedGroupId, setJoinedGroupId] = useState<string | null>(null);
  // Guest entry
  const [guestName, setGuestName] = useState('');
  const captcha = useCaptcha();
  const [googleBusy, setGoogleBusy] = useState(false);

  // Works signed out too (the token is the secret); reloads after signing in for is_member.
  const preview = useAsync(() => Group.invitePreview(token), [token, isAuthenticated]);

  // A real account has come back to the invite it was saved for: done with it.
  // Otherwise every later sign-in on this device would land in this event again.
  useEffect(() => {
    if (isAuthenticated && !isGuest && isRememberedGuestInvite(token)) forgetGuestInvite();
  }, [isAuthenticated, isGuest, token]);

  if (isLoadingAuth) return <Spinner />;

  if (joinedGroupId) {
    const toGroup = (state?: { linkedPhotos: number }) => navigate(`/groups/${joinedGroupId}`, { replace: true, state });
    return (
      <AuthShell title={t.join.selfieTitle(preview.data?.name ?? '')} subtitle={isGuest ? t.guest.selfieSubtitle : t.join.selfieSubtitle}>
        <div className="mb-4 flex justify-center text-teal-500"><ScanFace size={44} /></div>
        <QuickSelfie onEnrolled={(linkedPhotos) => toGroup({ linkedPhotos })} />
        <Button variant="ghost" className="mt-3 w-full" onClick={() => toGroup()}>{t.join.skip}</Button>
      </AuthShell>
    );
  }

  if (preview.loading && !preview.data) return <Spinner />;
  // Not while joining: the preview reloads after the guest sign-in and may see
  // the new membership before the selfie step is shown.
  if (preview.data?.is_member && !joining) return <Navigate to={`/groups/${preview.data.group_id}`} replace />;

  const join = async () => {
    setJoining(true);
    const res = await Group.join(token);
    setJoining(false);
    if (res.error) return setError(res.error);
    if (!profile?.face_enrolled_at) setJoinedGroupId(res.data);
    else navigate(`/groups/${res.data}`, { replace: true });
  };

  const joinAsGuest = async () => {
    setJoining(true);
    setError(null);
    const signedIn = await signInAsGuest(captcha.token);
    captcha.reset(); // a Turnstile token is single-use
    if (signedIn.error) {
      setJoining(false);
      return setError(signedIn.error);
    }
    // A name is optional; members see "Guest" otherwise. Not worth failing the join over.
    if (guestName.trim()) await updateProfile({ full_name: guestName });
    rememberGuestInvite(token); // to join with a real account later, if they sign in to one
    const res = await Group.join(token);
    setJoining(false);
    if (res.error) return setError(res.error);
    setJoinedGroupId(res.data); // a new guest never has a face profile yet
  };

  if (!preview.data) {
    return (
      <AuthShell title={t.join.invalidTitle}>
        <ErrorBanner error={preview.error} />
        <p className="text-sm text-slate-600">{t.join.invalidBody}</p>
        <Link to="/" className="mt-4 inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.join.goHome}</Link>
      </AuthShell>
    );
  }

  const g = preview.data;
  const facts = (
    <div className="mb-6 flex flex-wrap gap-4 text-sm text-slate-600">
      {g.event_date && <span className="flex items-center gap-1"><Calendar size={15} /> {formatDate(g.event_date)}</span>}
      <span className="flex items-center gap-1"><Users size={15} /> {t.common.members(g.member_count)}</span>
    </div>
  );

  if (!isAuthenticated) {
    const back = { from: location.pathname };
    return (
      <AuthShell title={t.join.title(g.name)} subtitle={t.guest.joinSubtitle}>
        {facts}
        <ErrorBanner error={error} />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void joinAsGuest();
          }}
          className="space-y-4"
        >
          <Field label={t.guest.nameLabel} hint={t.guest.nameHint}>
            <Input maxLength={100} autoComplete="name" placeholder={t.forms.examples.guestName} value={guestName} onChange={(e) => setGuestName(e.target.value)} />
          </Field>
          {captcha.element}
          <Button type="submit" className="w-full py-3.5 text-base" loading={joining} disabled={!captcha.ready}>
            <ScanFace size={18} /> {t.guest.findMyPhotos}
          </Button>
        </form>
        <p className="mt-3 text-xs text-slate-500">{t.guest.privacyNote}</p>
        <LegalNote className="mt-2 text-xs text-slate-600" />
        <div className="mt-6 border-t border-slate-100 pt-4">
          <GoogleButton
            label={t.auth.continueWithGoogle}
            loading={googleBusy}
            onClick={() => {
              setGoogleBusy(true);
              void signInWithGoogle(location.pathname).then((res) => {
                setGoogleBusy(false);
                if (res.error) setError(res.error);
              });
            }}
          />
        </div>
        <div className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm">
          <Link to="/login" state={back} className="inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.guest.haveAccount}</Link>
          <Link to="/register" state={back} className="inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.guest.createAccount}</Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={t.join.title(g.name)} subtitle={t.join.subtitle}>
      {facts}
      <ErrorBanner error={error} />
      <Button className="mt-2 w-full py-3" loading={joining} onClick={() => void join()}>{t.join.join}</Button>
      <p className="mt-4 text-xs text-slate-500">
        {profile?.face_enrolled_at ? t.join.tipEnrolled : t.join.tipNotEnrolled}
      </p>
    </AuthShell>
  );
}
