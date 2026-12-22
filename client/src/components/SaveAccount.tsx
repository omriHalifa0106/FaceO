// src/components/SaveAccount.tsx — guest → real account ("Save your photos").
//
// Both ways keep the guest's user id, so groups, face profile and photos stay:
//   * Google: linkIdentity (needs "Manual linking" on in Supabase Auth)
//   * e-mail: updateUser({ email }) → confirmation link → set a password in Profile
// A guest who already has an account signs in to it instead; the invite they
// came through is reopened so that account joins the event.
// Both ways first need the Terms + Privacy checkbox, like sign-up; the agreed
// version goes into the user's metadata.
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { MailCheck, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import GoogleButton from '@/components/GoogleButton';
import { AgreeCheckbox } from '@/components/LegalAgreement';
import { LEGAL_VERSION } from '@/config/legal';
import { Button, Card, ErrorBanner, Field, Input, SuccessBanner } from '@/components/ui';
import { isEmail } from '@/lib/validate';
import { linkGoogle, takeNativeAuthError } from '@/lib/oauth';
import { guestInvitePath } from '@/lib/guestInvite';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';

const AFTER_SAVE = '/profile?saved=1';

/** bare: no card or heading, for pages that already have their own (the guest /register page). */
export default function SaveAccount({ bare = false }: { bare?: boolean }) {
  const { convertGuestWithEmail, acceptLegal, authError } = useAuth();
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [agreeError, setAgreeError] = useState<string | null>(null);
  const agreeRef = useRef<HTMLDivElement>(null);

  /** True when the checkbox is ticked; otherwise shows its error and moves focus to it. */
  const checkAgreed = () => {
    if (agreed) return true;
    setAgreeError(t.legal.mustAgree);
    agreeRef.current?.querySelector('input')?.focus();
    return false;
  };
  // An error from the Google round trip: the native callback stores it, the web one lands in authError.
  const [error, setError] = useState<AppError | string | null>(() => takeNativeAuthError());

  const onGoogle = async () => {
    setError(null);
    if (!checkAgreed()) return;
    setGoogleBusy(true);
    const accepted = await acceptLegal(LEGAL_VERSION);
    if (accepted.error) {
      setGoogleBusy(false);
      return setError(accepted.error);
    }
    const res = await linkGoogle(AFTER_SAVE);
    setGoogleBusy(false); // on the web the page is leaving; in the app the browser opened
    if (res.error) setError(res.error);
  };

  const onEmail = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const invalid = !email.trim() ? t.forms.emailRequired : isEmail(email) ? null : t.forms.emailInvalid;
    setEmailError(invalid);
    if (invalid) return (e.currentTarget as HTMLFormElement).querySelector('input')?.focus();
    if (!checkAgreed()) return;
    setSending(true);
    const res = await convertGuestWithEmail(email, LEGAL_VERSION);
    setSending(false);
    if (res.error) return setError(res.error);
    if (res.data.needsConfirmation) setSentTo(email.trim());
    // Without confirmations the account is saved right away; the session update re-renders Profile.
  };

  const body = (
      <div className="space-y-4">
        <ErrorBanner error={error || authError} />
        {sentTo ? (
          <div className="flex items-start gap-2 text-sm text-slate-700">
            <MailCheck size={20} className="shrink-0 text-teal-700" />
            <SuccessBanner>{t.saveAccount.checkEmail(sentTo)}</SuccessBanner>
          </div>
        ) : (
          <>
            <div ref={agreeRef}>
              <AgreeCheckbox
                checked={agreed}
                error={agreeError}
                onChange={(checked) => {
                  setAgreeError(null);
                  setAgreed(checked);
                }}
              />
            </div>
            <GoogleButton label={t.saveAccount.google} loading={googleBusy} onClick={() => void onGoogle()} />
            <p className="text-center text-xs text-slate-500">{t.saveAccount.or}</p>
            <form onSubmit={onEmail} noValidate className="space-y-3">
              <Field label={t.common.email} hint={t.saveAccount.emailHint} error={emailError}>
                <Input type="email" placeholder={t.forms.examples.email} required autoComplete="email" value={email} onChange={(e) => { setEmailError(null); setEmail(e.target.value); }} />
              </Field>
              <Button type="submit" className="w-full" loading={sending}>{t.saveAccount.emailButton}</Button>
            </form>
          </>
        )}
        <p className="text-center text-sm text-slate-600">
          {t.saveAccount.haveAccount}{' '}
          <Link to="/login" state={{ from: guestInvitePath() ?? '/' }} className="inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">
            {t.auth.signIn}
          </Link>
        </p>
      </div>
  );

  if (bare) return body;
  return (
    <Card className="border-teal-200 bg-teal-50/50">
      <div className="mb-4 flex items-start gap-3">
        <ShieldCheck size={24} className="mt-0.5 shrink-0 text-teal-700" />
        <div>
          <h2 className="font-semibold text-slate-900">{t.saveAccount.title}</h2>
          <p className="mt-1 text-sm text-slate-600">{t.saveAccount.body}</p>
        </div>
      </div>
      {body}
    </Card>
  );
}
