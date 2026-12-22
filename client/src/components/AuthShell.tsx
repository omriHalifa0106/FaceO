// src/components/AuthShell.tsx — centered card used by the public auth pages
import type { ReactNode } from 'react';
import LanguageSwitcher from '@/i18n/LanguageSwitcher';
import Logo from '@/components/Logo';
import LegalLinks from '@/components/LegalLinks';
import { cn } from '@/components/ui';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';

/**
 * wide: a wider card for long forms (sign-up), so fields can sit two per row
 * on desktop instead of making the page scroll.
 */
export default function AuthShell({
  title,
  subtitle,
  wide = false,
  children,
}: {
  title: string;
  subtitle?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <div className="relative flex min-h-screen flex-col bg-slate-50 px-4">
      {/* Language first: someone who can't read the page has to find it without reading. */}
      <header className="flex justify-end pt-[max(1rem,env(safe-area-inset-top))]">
        <LanguageSwitcher />
      </header>
      <main className="flex flex-1 items-center justify-center py-6 sm:py-8">
        <div className={cn('w-full', wide ? 'max-w-xl' : 'max-w-md')}>
          <div className={cn('flex justify-center', wide ? 'mb-4' : 'mb-5')}>
            {wide ? <Logo size="md" /> : <Logo size="lg" stacked />}
          </div>
          <div className="rounded-2xl border border-slate-100 bg-white p-6 shadow-sm sm:p-8">
            <h1 className="text-xl font-bold text-slate-900">{title}</h1>
            {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
            <div className="mt-6">{children}</div>
          </div>
          <LegalLinks className="mt-4 justify-center" />
        </div>
      </main>
    </div>
  );
}
