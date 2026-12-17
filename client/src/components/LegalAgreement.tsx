// src/components/LegalAgreement.tsx — "... the Terms of Use and the Privacy Policy",
// with links. The sentence is built from i18n parts so the links can sit
// anywhere in it, in every language.
import { Link } from 'react-router-dom';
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

/** Small print under a button that creates an account (Google, guest). */
export default function LegalNote({ className }: { className?: string }) {
  const { t } = useI18n();
  return (
    <p className={className ?? 'mt-3 text-center text-xs text-slate-600'}>
      <LegalSentence prefix={t.legal.byContinuing} and={t.legal.byContinuingAnd} />
    </p>
  );
}
