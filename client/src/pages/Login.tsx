// src/pages/Login.tsx
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import type { AppError } from '@/lib/result';
import AuthShell from '@/components/AuthShell';
import { useCaptcha } from '@/components/Captcha';
import GoogleButton from '@/components/GoogleButton';
import LegalNote from '@/components/LegalAgreement';
import { guestInvitePath } from '@/lib/guestInvite';
import { signInWithGoogle, takeNativeAuthError } from '@/lib/oauth';
import { Button, ErrorBanner, Field, Input, PasswordInput, focusFirstInvalid } from '@/components/ui';
import { hasErrors, isEmail, type FieldErrors } from '@/lib/validate';
import { useI18n } from '@/i18n/I18nProvider';

export default function Login() {
  const { signIn, authError, clearAuthError, isAuthenticated, isGuest } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  // A guest signing in to their real account goes back to the event they came
  // in through, so that account joins it too.
  const from = (location.state as { from?: string } | null)?.from || (isGuest && guestInvitePath()) || '/';
  const captcha = useCaptcha();
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<AppError | string | null>(() => takeNativeAuthError());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<FieldErrors<'email' | 'password'>>({});
  const formRef = useRef<HTMLFormElement>(null);
  // A sign-in error belongs to this page: don't carry it to /register or elsewhere.
  useEffect(() => clearAuthError, [clearAuthError]);

  // A guest may still sign in to a real account (that replaces the guest session;
  // their own face profile finds them in the photos again).
  if (isAuthenticated && !isGuest && !submitting) return <Navigate to={from} replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const next = {
      email: !email.trim() ? t.forms.emailRequired : isEmail(email) ? undefined : t.forms.emailInvalid,
      password: password ? undefined : t.forms.passwordRequired,
    };
    setErrors(next);
    if (hasErrors(next)) return focusFirstInvalid(formRef.current);
    setSubmitting(true);
    const res = await signIn(email, password, captcha.token);
    captcha.reset();
    setSubmitting(false);
    if (!res.error) return navigate(from, { replace: true });
    // Don't leave a wrong password in the field: clear it and let the user retype.
    setPassword('');
    formRef.current?.querySelector<HTMLInputElement>('input[autocomplete="current-password"]')?.focus();
  };

  return (
    <AuthShell title={t.auth.signInTitle} subtitle={t.auth.signInSubtitle}>
      <form ref={formRef} onSubmit={onSubmit} noValidate className="space-y-4">
        <ErrorBanner error={googleError || authError} />
        {/* Say where sign-in leads when it isn't the home page, so it doesn't look random. */}
        {from !== '/' && (
          <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600" role="note">
            {from.startsWith('/join/') ? t.auth.returnToInvite : t.auth.returnToPage}
          </p>
        )}
        <Field label={t.common.email} error={errors.email}>
          <Input type="email" placeholder={t.forms.examples.email} autoComplete="email" required value={email} onChange={(e) => { clearAuthError(); setErrors((x) => ({ ...x, email: undefined })); setEmail(e.target.value); }} />
        </Field>
        <Field label={t.common.password} error={errors.password}>
          <PasswordInput autoComplete="current-password" required value={password} onChange={(e) => { clearAuthError(); setErrors((x) => ({ ...x, password: undefined })); setPassword(e.target.value); }} />
        </Field>
        <div className="text-end text-sm">
          <Link to="/forgot-password" className="inline-flex min-h-11 items-center text-teal-700 hover:underline">{t.auth.forgotPassword}</Link>
        </div>
        {captcha.element}
        <Button type="submit" loading={submitting} disabled={!captcha.ready} className="w-full py-3">{t.auth.signIn}</Button>
      </form>
      <p className="my-4 text-center text-xs text-slate-500">{t.saveAccount.or}</p>
      <GoogleButton
        label={t.auth.continueWithGoogle}
        loading={googleBusy}
        onClick={() => {
          setGoogleError(null);
          setGoogleBusy(true);
          void signInWithGoogle(from).then((res) => {
            setGoogleBusy(false);
            if (res.error) setGoogleError(res.error);
          });
        }}
      />
      <LegalNote />
      <p className="mt-6 text-center text-sm text-slate-500">
        {t.auth.newHere}{' '}
        <Link to="/register" state={location.state} className="inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.auth.createAccountLink}</Link>
      </p>
    </AuthShell>
  );
}
