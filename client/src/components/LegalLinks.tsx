// src/components/LegalLinks.tsx — "Privacy · Terms", for footers.
import { Link } from 'react-router-dom';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

export default function LegalLinks({ className }: { className?: string }) {
  const { t } = useI18n();
  const link = 'inline-flex min-h-11 items-center px-2 text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline';
  return (
    <nav aria-label={t.legal.navLabel} className={cn('flex flex-wrap items-center text-sm', className)}>
      <Link to="/privacy" className={link}>{t.legal.privacy}</Link>
      <span aria-hidden className="text-slate-300">·</span>
      <Link to="/terms" className={link}>{t.legal.terms}</Link>
    </nav>
  );
}
