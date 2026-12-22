// src/components/LegalAgreement.tsx — "... the Terms of Use and the Privacy Policy",
// with links. The sentence is built from i18n parts so the links can sit
// anywhere in it, in every language.
import { Link } from 'react-router-dom';
import { useId } from 'react';
import { FieldError } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

export function LegalSentence({ prefix, and }: { prefix: string; and: string }) {
  const { t } = useI18n();
  const link = 'font-medium text-teal-800 underline underline-offset-2';
  return (
    <>
      {prefix}
      <Link to="/terms" target="_blank" rel="noopener" className={link}>{t.legal.termsLong}</Link>
      {and}
      <Link to="/privacy" target="_blank" rel="noopener" className={link}>{t.legal.privacyLong}</Link>
      {t.legal.end}
    </>
  );
}

/** "I have read and agree to the Terms ... and the Privacy Policy" checkbox, with its inline error. */
export function AgreeCheckbox({ checked, error, onChange }: { checked: boolean; error?: string | null; onChange: (checked: boolean) => void }) {
  const { t } = useI18n();
  const errorId = useId();
  return (
    <div>
      <label className="flex min-h-11 items-start gap-3 text-sm text-slate-700">
        <input
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 accent-teal-600"
          checked={checked}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span><LegalSentence prefix={t.legal.iAgree} and={t.legal.iAgreeAnd} /></span>
      </label>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}

/** Small print under a button that creates an account (Google, guest). */
export default function LegalNote({ className }: { className?: string }) {
  const { t } = useI18n();
  return (
    <p className={className ?? 'mt-3 text-center text-xs text-slate-600'}>
      <LegalSentence prefix={t.legal.byContinuing} and={t.legal.byContinuingAnd} />
    </p>
  );
}
