// src/pages/Profile.tsx — profile details, avatar, face enrollment, password
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Camera } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { uploadAvatar } from '@/lib/storage';
import FaceEnrollment from '@/components/FaceEnrollment';
import SaveAccount from '@/components/SaveAccount';
import LegalLinks from '@/components/LegalLinks';
import AccountCard from '@/components/AccountCard';
import PasswordStrength from '@/components/PasswordStrength';
import { Avatar, Button, Card, ErrorBanner, Field, Input, PasswordInput, PageHeader, SuccessBanner, cn } from '@/components/ui';
import { MIN_PASSWORD } from '@/lib/validate';
import type { AppError } from '@/lib/result';
import { LANGUAGES, useI18n } from '@/i18n/I18nProvider';

export default function Profile() {
  const { profile, user, isGuest, updateProfile, updatePassword, setProfile } = useAuth();
  // Guests (no account) have no e-mail or password, and can't upload an avatar.
  const { t, lang, setLang } = useI18n();
  const [params] = useSearchParams();
  const welcome = params.get('welcome') === '1';
  // Back from saving a guest account (e-mail link or Google).
  const saved = params.get('saved') === '1';

  const [details, setDetails] = useState({ full_name: profile?.full_name ?? '', phone: profile?.phone ?? '' });
  const [detailsMsg, setDetailsMsg] = useState<string | null>(null);
  const [detailsErr, setDetailsErr] = useState<AppError | null>(null);
  const [saving, setSaving] = useState(false);

  const avatarInput = useRef<HTMLInputElement>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarErr, setAvatarErr] = useState<AppError | null>(null);

  const [password, setPassword] = useState('');
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<AppError | string | null>(null);
  const [pwFieldErr, setPwFieldErr] = useState<string | null>(null);
  const [pwSaving, setPwSaving] = useState(false);

  // Back from saving a guest account with Google: a guest who never typed a
  // name gets the Google one. An existing name is never replaced here; the
  // person can still change it below.
  const googleName = String(user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? '').trim();
  const fillName = saved && !isGuest && !!profile && !profile.full_name.trim() && !!googleName;
  useEffect(() => {
    if (!fillName) return;
    void updateProfile({ full_name: googleName }).then((res) => {
      if (res.data) setDetails((d) => ({ ...d, full_name: res.data.full_name }));
    });
  }, [fillName, googleName, updateProfile]);
  // Saved with e-mail: there is no password yet, so signing in elsewhere needs one.
  const needsPassword = saved && !isGuest && !!user?.identities?.some((i) => i.provider === 'email');

  const saveDetails = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setDetailsMsg(null);
    const res = await updateProfile({ full_name: details.full_name, phone: details.phone });
    setSaving(false);
    if (res.error) setDetailsErr(res.error);
    else {
      setDetailsErr(null);
      setDetailsMsg(t.common.saved);
    }
  };

  const changeAvatar = async (file: File | undefined) => {
    if (!file) return;
    setAvatarBusy(true);
    setAvatarErr(null);
    const res = await uploadAvatar(file);
    setAvatarBusy(false);
    if (res.error) setAvatarErr(res.error);
    else setProfile(res.data);
  };

  const savePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    const invalid = !password ? t.forms.passwordRequired : password.length < MIN_PASSWORD ? t.common.passwordTooShort(MIN_PASSWORD) : null;
    setPwFieldErr(invalid);
    if (invalid) return (e.currentTarget as HTMLFormElement).querySelector('input')?.focus();
    setPwSaving(true);
    const res = await updatePassword(password);
    setPwSaving(false);
    if (res.error) setPwErr(res.error);
    else {
      setPwErr(null);
      setPassword('');
      setPwMsg(t.profile.passwordUpdated);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title={t.profile.title} />

      {isGuest && <SaveAccount />}
      {saved && !isGuest && (
        <SuccessBanner>
          {t.saveAccount.done}
          {needsPassword && <> {t.saveAccount.setPasswordHint}</>}
        </SuccessBanner>
      )}

      {welcome && !profile?.face_enrolled_at && (
        <SuccessBanner>{t.profile.welcome}</SuccessBanner>
      )}

      <Card>
        <h2 className="mb-4 font-semibold text-slate-900">{t.profile.faceSection}</h2>
        <FaceEnrollment />
      </Card>

      <Card>
        <h2 className="mb-4 font-semibold text-slate-900">{t.profile.detailsSection}</h2>
        <div className={cn('mb-5 flex items-center gap-4', isGuest && 'hidden')}>
          <Avatar name={profile?.full_name ?? ''} avatarKey={profile?.avatar_key} size={72} />
          <div>
            <Button variant="secondary" loading={avatarBusy} onClick={() => avatarInput.current?.click()}>
              <Camera size={16} /> {t.profile.changePicture}
            </Button>
            <p className="mt-1 text-xs text-slate-500">{t.profile.pictureHint}</p>
            <input
              ref={avatarInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => {
                void changeAvatar(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
        </div>
        <ErrorBanner error={avatarErr} />
        <form onSubmit={saveDetails} className="mt-4 space-y-4">
          <ErrorBanner error={detailsErr} />
          {detailsMsg && <SuccessBanner>{detailsMsg}</SuccessBanner>}
          {!isGuest && (
            <Field label={t.common.email}>
              <Input type="email" value={user?.email ?? ''} disabled className="bg-slate-50 text-slate-500" />
            </Field>
          )}
          <Field label={t.common.fullName}>
            <Input required maxLength={100} placeholder={t.forms.examples.fullName} value={details.full_name} onChange={(e) => setDetails((d) => ({ ...d, full_name: e.target.value }))} />
          </Field>
          {!isGuest && (
            <Field label={t.auth.phoneOptional} hint={t.profile.phoneHint}>
              <Input type="tel" autoComplete="tel" maxLength={32} placeholder={t.forms.examples.phone} value={details.phone} onChange={(e) => setDetails((d) => ({ ...d, phone: e.target.value }))} />
            </Field>
          )}
          <Button type="submit" loading={saving}>{t.common.save}</Button>
        </form>
      </Card>

      <Card>
        <h2 className="mb-1 font-semibold text-slate-900">{t.profile.languageSection}</h2>
        <p className="mb-4 text-sm text-slate-500">{t.profile.languageHint}</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t.profile.languageSection}>
          {LANGUAGES.map((l) => (
            <button
              key={l.code}
              type="button"
              role="radio"
              aria-checked={lang === l.code}
              onClick={() => setLang(l.code)}
              className={
                lang === l.code
                  ? 'rounded-xl border-2 border-teal-500 bg-teal-50 px-5 py-2.5 text-sm font-semibold text-teal-700'
                  : 'rounded-xl border-2 border-slate-200 bg-white px-5 py-2.5 text-sm font-medium text-slate-600 hover:border-teal-300'
              }
            >
              {l.label}
            </button>
          ))}
        </div>
      </Card>

      <Card className={cn(isGuest && 'hidden')}>
        <h2 className="mb-4 font-semibold text-slate-900">{t.profile.passwordSection}</h2>
        <form onSubmit={savePassword} noValidate className="space-y-4">
          <ErrorBanner error={pwErr} />
          {pwMsg && <SuccessBanner>{pwMsg}</SuccessBanner>}
          <Field label={t.auth.newPassword} error={pwFieldErr}>
            <PasswordInput autoComplete="new-password" aria-describedby={password ? 'profile-password-rules' : undefined} value={password} onChange={(e) => { setPwFieldErr(null); setPassword(e.target.value); }} />
          </Field>
          {password && <PasswordStrength id="profile-password-rules" password={password} email={user?.email ?? ''} />}
          <Button type="submit" loading={pwSaving}>{t.profile.updatePassword}</Button>
        </form>
      </Card>

      {!isGuest && <AccountCard />}

      <LegalLinks className="justify-center" />
    </div>
  );
}
