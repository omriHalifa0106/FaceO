// src/pages/NotFound.tsx — unknown address (old or mistyped link)
import { Link, useLocation } from 'react-router-dom';
import AuthShell from '@/components/AuthShell';
import { useAuth } from '@/context/AuthContext';
import { useI18n } from '@/i18n/I18nProvider';

export default function NotFound() {
  const { t } = useI18n();
  const { isAuthenticated } = useAuth();
  const { pathname } = useLocation();
  return (
    <AuthShell title={t.notFound.title} subtitle={t.notFound.body}>
      <p className="mb-6 truncate rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-500" dir="ltr">
        {pathname}
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        <Link
          to="/"
          className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800"
        >
          {isAuthenticated ? t.notFound.home : t.notFound.signIn}
        </Link>
        {isAuthenticated && (
          <Link
            to="/groups"
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-teal-400"
          >
            {t.notFound.groups}
          </Link>
        )}
      </div>
      <p className="mt-6 text-sm text-slate-500">{t.notFound.inviteHint}</p>
    </AuthShell>
  );
}
