// src/pages/PasswordReset.tsx — "forgot password" request + "set new password" from the email link
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import AuthShell from '@/components/AuthShell';
import { useCaptcha } from '@/components/Captcha';
import { Button, ErrorBanner, Field, Input, PasswordInput, SuccessBanner, Spinner } from '@/components/ui';
import { isEmail, MIN_PASSWORD } from '@/lib/validate';
import PasswordStrength from '@/components/PasswordStrength';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';

export function ForgotPassword() {
  const { sendPasswordReset } = useAuth();
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const captcha = useCaptcha();

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const invalid = !email.trim() ? t.forms.emailRequired : isEmail(email) ? null : t.forms.emailInvalid;
    setEmailError(invalid);
    if (invalid) return (e.currentTarget as HTMLFormElement).querySelector('input')?.focus();
    setSubmitting(true);
    const res = await sendPasswordReset(email, captcha.token);
    captcha.reset();
    setSubmitting(false);
    if (res.error) setError(res.error);
    else setSent(true);
  };

  return (
    <AuthShell title={t.auth.resetTitle} subtitle={t.auth.resetSubtitle}>
      {sent ? (
        <SuccessBanner>{t.auth.resetSent(email)}</SuccessBanner>
      ) : (
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <ErrorBanner error={error} />
          <Field label={t.common.email} error={emailError}>
            <Input type="email" placeholder={t.forms.examples.email} required autoComplete="email" value={email} onChange={(e) => { setEmailError(null); setEmail(e.target.value); }} />
          </Field>
          {captcha.element}
          <Button type="submit" loading={submitting} disabled={!captcha.ready} className="w-full py-3">{t.auth.sendResetLink}</Button>
        </form>
      )}
      <p className="mt-6 text-center text-sm">
        <Link to="/login" className="inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.auth.backToSignIn}</Link>
      </p>
    </AuthShell>
  );
}

/** Reached from the recovery email; Supabase signs the user in from the URL first. */
export function ResetPassword() {
  const { updatePassword, isAuthenticated, isLoadingAuth, user } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<AppError | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (isLoadingAuth) return <Spinner />;

  if (!isAuthenticated) {
    return (
      <AuthShell title={t.auth.linkExpiredTitle}>
        <p className="text-sm text-slate-600">{t.auth.linkExpiredBody}</p>
        <Link to="/forgot-password" className="mt-4 inline-flex min-h-11 items-center font-semibold text-teal-700 hover:underline">{t.auth.requestNewLink}</Link>
      </AuthShell>
    );
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const invalid = !password ? t.forms.passwordRequired : password.length < MIN_PASSWORD ? t.common.passwordTooShort(MIN_PASSWORD) : null;
    setFieldError(invalid);
    if (invalid) return (e.currentTarget as HTMLFormElement).querySelector('input')?.focus();
    setSubmitting(true);
    const res = await updatePassword(password);
    setSubmitting(false);
    if (res.error) setError(res.error);
    else navigate('/', { replace: true });
  };

  return (
    <AuthShell title={t.auth.newPasswordTitle}>
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <ErrorBanner error={error} />
        <Field label={t.auth.newPassword} error={fieldError}>
          <PasswordInput required autoComplete="new-password" aria-describedby="reset-password-rules" value={password} onChange={(e) => { setFieldError(null); setPassword(e.target.value); }} />
        </Field>
        <PasswordStrength id="reset-password-rules" password={password} email={user?.email ?? ''} />
        <Button type="submit" loading={submitting} className="w-full py-3">{t.auth.savePassword}</Button>
      </form>
    </AuthShell>
  );
}
