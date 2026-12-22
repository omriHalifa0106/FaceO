// src/pages/Legal.tsx — /privacy and /terms, public, signed in or not.
import { Fragment, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ArrowLeft } from 'lucide-react';
import Logo from '@/components/Logo';
import LegalLinks from '@/components/LegalLinks';
import LanguageSwitcher from '@/i18n/LanguageSwitcher';
import { LEGAL, type Localized } from '@/config/legal';
import { LEGAL_DOCS } from '@/i18n/legal';
import { useI18n, type Lang } from '@/i18n/I18nProvider';

/** Replace {key} with its value from LEGAL, or a highlighted "to be decided" marker. */
function fill(text: string, lang: Lang, tbd: (what: string) => string): ReactNode[] {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    if (!m) return <Fragment key={i}>{part}</Fragment>;
    const key = m[1] as keyof typeof LEGAL;
    const raw = LEGAL[key] as string | Localized | null | undefined;
    const value = raw == null ? null : typeof raw === 'string' ? raw : raw[lang];
    if (value) {
      return key === 'contactEmail' ? (
        <a key={i} href={`mailto:${value}`} dir="ltr" className="font-medium text-teal-800 underline">{value}</a>
      ) : (
        <Fragment key={i}>{value}</Fragment>
      );
    }
    return (
      <mark key={i} className="rounded bg-amber-100 px-1 text-amber-900">
        {tbd(key)}
      </mark>
    );
  });
}

export default function Legal({ doc }: { doc: 'privacy' | 'terms' }) {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const d = LEGAL_DOCS[lang][doc];
  const f = (text: string) => fill(text, lang, t.legal.tbd);
  useDocumentTitle(d.title);

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6">
        <Link to="/" aria-label={t.legal.home}><Logo /></Link>
        <LanguageSwitcher />
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
          className="mb-4 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft size={16} className="rtl:-scale-x-100" /> {t.legal.back}
        </button>
        <article className="rounded-2xl border border-slate-100 bg-white p-6 shadow-sm sm:p-10">
          <h1 className="text-2xl font-bold text-slate-900">{d.title}</h1>
          <p className="mt-1 text-sm text-slate-500">{t.legal.lastUpdated} {f('{lastUpdated}')}</p>
          <p className="mt-6 text-slate-700">{f(d.intro)}</p>
          {d.sections.map((s) => (
            <section key={s.title} className="mt-8">
              <h2 className="text-lg font-semibold text-slate-900">{s.title}</h2>
              {s.body.map((block, i) =>
                typeof block === 'string' ? (
                  <p key={i} className="mt-2 text-slate-700">{f(block)}</p>
                ) : (
                  <ul key={i} className="mt-2 list-disc space-y-1.5 ps-5 text-slate-700">
                    {block.map((item) => <li key={item}>{f(item)}</li>)}
                  </ul>
                ),
              )}
            </section>
          ))}
        </article>
        <LegalLinks className="mt-6 justify-center" />
      </main>
    </div>
  );
}
