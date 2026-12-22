// src/pages/Register.tsx
import { useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { MailCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import AuthShell from '@/components/AuthShell';
import { useCaptcha } from '@/components/Captcha';
import GoogleButton from '@/components/GoogleButton';
import LegalNote, { LegalSentence } from '@/components/LegalAgreement';
import { LEGAL_VERSION } from '@/config/legal';
import SaveAccount from '@/components/SaveAccount';
import { useSignOut } from '@/components/SignOutDialog';
import PasswordStrength from '@/components/PasswordStrength';
import { signInWithGoogle } from '@/lib/oauth';
import { Button, ErrorBanner, Field, FieldError, Input, PasswordInput, focusFirstInvalid } from '@/components/ui';
import { hasErrors, isEmail, MIN_PASSWORD, type FieldErrors } from '@/lib/validate';
import { useI18n } from '@/i18n/I18nProvider';

/**
 * A guest doesn't sign up from scratch: saving the guest account keeps the same
 * user id, so events, face profile and photos stay, and the profile (including
 * the name) is left exactly as it is. Starting over means signing out first.
 */
function GuestRegister() {
  const { t } = useI18n();
  const signOut = useSignOut();
  return (
    <AuthShell title={t.guestRegister.title} subtitle={t.guestRegister.body}>
      {signOut.dialog}
      <SaveAccount bare />
      <div className="mt-6 border-t border-slate-100 pt-4 text-center">
        <button
          type="button"
          onClick={signOut.request}
          className="min-h-11 text-sm font-medium text-slate-600 underline-offset-2 hover:underline"
        >
          {t.guestRegister.startFresh}
        </button>
      </div>
    </AuthShell>
  );
}

export default function Register() {
  const { signUp, authError, clearAuthError, isAuthenticated, isGuest } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  const [form, setForm] = useState({ fullName: '', email: '', password: '', confirm: '' });
  const [agreed, setAgreed] = useState(false);
  type Key = keyof typeof form | 'agreed';
  const [errors, setErrors] = useState<FieldErrors<Key>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmSent, setConfirmSent] = useState(false);
  const captcha = useCaptcha();
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);

  if (isGuest) return <GuestRegister />;
  if (isAuthenticated && !confirmSent) return <Navigate to={from || '/profile?welcome=1'} replace />;

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    clearAuthError();
    setErrors((errs) => ({ ...errs, [key]: undefined }));
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const next: FieldErrors<Key> = {
      fullName: form.fullName.trim() ? undefined : t.forms.nameRequired,
      email: !form.email.trim() ? t.forms.emailRequired : isEmail(form.email) ? undefined : t.forms.emailInvalid,
      password: !form.password
        ? t.forms.passwordRequired
        : form.password.length < MIN_PASSWORD
          ? t.common.passwordTooShort(MIN_PASSWORD)
          : undefined,
      confirm: !form.confirm
        ? t.forms.confirmRequired
        : form.password && form.confirm !== form.password
          ? t.auth.passwordsDontMatch
          : undefined,
      agreed: agreed ? undefined : t.legal.mustAgree,
    };
    setErrors(next);
    if (hasErrors(next)) return focusFirstInvalid(formRef.current);
    setSubmitting(true);
    const res = await signUp({
      email: form.email,
      password: form.password,
      fullName: form.fullName,
      captchaToken: captcha.token,
      acceptedLegalVersion: LEGAL_VERSION,
    });
    captcha.reset();
    setSubmitting(false);
    if (res.error) return;
    if (res.data.needsConfirmation) setConfirmSent(true);
    // New users go to their profile to set up face recognition (or back to an invite link).
    else navigate(from || '/profile?welcome=1', { replace: true });
  };

  if (confirmSent) {
    return (
      <AuthShell title={t.auth.checkEmailTitle}>
        <div className="flex flex-col items-center gap-3 text-center">
          <MailCheck size={40} className="text-teal-500" />
          <p className="text-sm text-slate-600">{t.auth.checkEmailBody(form.email)}</p>
          <Link to="/login" state={location.state} className="inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.auth.backToSignIn}</Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell wide title={t.auth.registerTitle} subtitle={t.auth.registerSubtitle}>
      <form ref={formRef} onSubmit={onSubmit} noValidate className="space-y-4">
        <ErrorBanner error={googleError || authError} />
        {(authError?.code === 'user_already_exists' || authError?.code === 'email_exists') && (
          <p className="-mt-2 text-center text-sm">
            <Link to="/login" state={location.state} className="inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.auth.signIn}</Link>
            {' · '}
            <Link to="/forgot-password" className="inline-flex min-h-11 items-center text-teal-700 hover:underline">{t.auth.forgotPassword}</Link>
          </p>
        )}
        {/* Two per row from sm up, so the card fits a laptop screen. */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t.common.fullName} error={errors.fullName}>
            <Input required autoComplete="name" maxLength={100} placeholder={t.forms.examples.fullName} value={form.fullName} onChange={set('fullName')} />
          </Field>
          {/* No phone at sign-up: nothing uses it yet, so don't ask for it (it stays editable in Profile). */}
          <Field label={t.common.email} error={errors.email}>
            <Input type="email" placeholder={t.forms.examples.email} required autoComplete="email" value={form.email} onChange={set('email')} />
          </Field>
          <Field label={t.common.password} error={errors.password}>
            <PasswordInput required autoComplete="new-password" aria-describedby="register-password-rules" value={form.password} onChange={set('password')} />
          </Field>
          <Field label={t.auth.confirmPassword} error={errors.confirm}>
            <PasswordInput required autoComplete="new-password" value={form.confirm} onChange={set('confirm')} />
          </Field>
          <div className="sm:col-span-2">
            <PasswordStrength id="register-password-rules" password={form.password} email={form.email} />
          </div>
        </div>
        <details className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
          <summary className="min-h-6 cursor-pointer font-medium text-slate-800">{t.legal.summaryTitle}</summary>
          <ul className="mt-2 list-disc space-y-1 ps-5">
            {t.legal.summaryPoints.map((point) => <li key={point}>{point}</li>)}
          </ul>
        </details>
        <div>
          <label className="flex min-h-11 items-start gap-3 text-sm text-slate-700">
            <input
              type="checkbox"
              className="mt-0.5 h-5 w-5 shrink-0 accent-teal-600"
              checked={agreed}
              aria-invalid={errors.agreed ? true : undefined}
              aria-describedby={errors.agreed ? 'register-agree-error' : undefined}
              onChange={(e) => {
                setErrors((errs) => ({ ...errs, agreed: undefined }));
                setAgreed(e.target.checked);
              }}
            />
            <span><LegalSentence prefix={t.legal.iAgree} and={t.legal.iAgreeAnd} /></span>
          </label>
          {errors.agreed && <FieldError id="register-agree-error">{errors.agreed}</FieldError>}
        </div>
        {captcha.element}
        <Button type="submit" loading={submitting} disabled={!captcha.ready} className="w-full py-3">{t.auth.createAccount}</Button>
      </form>
      <p className="my-4 text-center text-xs text-slate-500">{t.saveAccount.or}</p>
      <GoogleButton
        label={t.auth.continueWithGoogle}
        loading={googleBusy}
        onClick={() => {
          setGoogleError(null);
          setGoogleBusy(true);
          // New Google users land on their profile to set up face recognition (or back on the invite).
          void signInWithGoogle(from || '/profile?welcome=1').then((res) => {
            setGoogleBusy(false);
            if (res.error) setGoogleError(res.error.message);
          });
        }}
      />
      <LegalNote />
      <p className="mt-6 text-center text-sm text-slate-500">
        {t.auth.haveAccount}{' '}
        <Link to="/login" state={location.state} className="inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.auth.signIn}</Link>
      </p>
    </AuthShell>
  );
}
