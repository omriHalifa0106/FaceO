// src/components/ui.tsx — small shared UI primitives (Tailwind)
/* eslint-disable react-refresh/only-export-components */
import { useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Loader2, X } from 'lucide-react';
import { clsx } from 'clsx';
import { r2PublicUrl } from '@/lib/supabaseClient';
import { useBackHandler } from '@/hooks/useBackHandler';
import type { AppError } from '@/lib/result';
import { currentLocale, useI18n } from '@/i18n/I18nProvider';

export const cn = clsx;

// -----------------------------------------------------------------------------
type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-teal-600 text-white hover:bg-teal-700 disabled:bg-teal-300',
  secondary: 'bg-white text-slate-700 border border-slate-200 hover:border-teal-400 disabled:opacity-50',
  danger: 'bg-red-600 text-white hover:bg-red-700 disabled:bg-red-300',
  ghost: 'text-slate-600 hover:bg-slate-100 disabled:opacity-50',
};

export function Button({
  variant = 'primary',
  loading = false,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed',
        VARIANTS[variant],
        className,
      )}
    >
      {loading && <Loader2 size={16} className="animate-spin" />}
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...rest}
      className={cn(
        'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/30',
        className,
      )}
    />
  );
}

export function TextArea({ className, ...rest }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...rest}
      className={cn(
        'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/30',
        className,
      )}
    />
  );
}

export function Spinner({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-slate-400" role="status">
      <Loader2 className="animate-spin" size={20} />
      <span className="text-sm">{label ?? t.common.loading}</span>
    </div>
  );
}

export function ErrorBanner({ error, onRetry }: { error: AppError | string | null | undefined; onRetry?: () => void }) {
  const { t, translateError } = useI18n();
  if (!error) return null;
  const message = translateError(typeof error === 'string' ? error : error.message);
  return (
    <div className="flex items-start gap-2 rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-700" role="alert">
      <AlertCircle size={18} className="mt-0.5 shrink-0" />
      <span className="flex-1">{message}</span>
      {onRetry && (
        <button onClick={onRetry} className="font-semibold underline">
          {t.common.retry}
        </button>
      )}
    </div>
  );
}

export function SuccessBanner({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-teal-100 bg-teal-50 p-3 text-sm text-teal-800" role="status">
      <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
      <span className="flex-1">{children}</span>
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-white px-6 py-12 text-center">
      {icon && <div className="mb-3 flex justify-center text-slate-300">{icon}</div>}
      <p className="font-semibold text-slate-700">{title}</p>
      {children && <div className="mt-2 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('rounded-2xl border border-slate-100 bg-white p-5 shadow-sm', className)}>{children}</div>;
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="truncate text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-slate-500">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
  wide = false,
  fullScreenMobile = false,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  wide?: boolean;
  /** Take the whole screen on phones (photo viewer); otherwise a bottom sheet. */
  fullScreenMobile?: boolean;
}) {
  const { t } = useI18n();
  useBackHandler(open, onClose);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className={cn(
        'fixed inset-0 z-50 flex justify-center bg-slate-900/60 sm:items-center sm:p-4',
        fullScreenMobile ? 'items-stretch' : 'items-end',
      )}
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          'w-full overflow-y-auto overscroll-contain bg-white shadow-2xl sm:max-h-[92vh] sm:rounded-2xl',
          fullScreenMobile ? 'h-full sm:h-auto' : 'max-h-[88vh] rounded-t-2xl',
          wide ? 'sm:max-w-5xl' : 'sm:max-w-md',
        )}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div
          className={cn(
            'sticky top-0 z-10 flex items-center justify-between border-b border-slate-100 bg-white px-5 py-2',
            fullScreenMobile && 'pt-[max(0.5rem,env(safe-area-inset-top))] sm:pt-2',
          )}
        >
          <div className="font-semibold text-slate-900">{title}</div>
          <button onClick={onClose} className="-me-2 flex h-11 w-11 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100" aria-label={t.common.close}>
            <X size={22} />
          </button>
        </div>
        <div className={cn('p-5', !fullScreenMobile && 'pb-[max(1.25rem,env(safe-area-inset-bottom))]')}>{children}</div>
      </div>
    </div>
  );
}

export function Avatar({ name, avatarKey, size = 40 }: { name: string; avatarKey?: string | null; size?: number }) {
  const url = r2PublicUrl(avatarKey);
  const initial = (name || '?').trim().charAt(0).toUpperCase() || '?';
  return url ? (
    <img src={url} alt={name} style={{ width: size, height: size }} className="shrink-0 rounded-full object-cover" />
  ) : (
    <div
      style={{ width: size, height: size, fontSize: size * 0.4 }}
      className="flex shrink-0 items-center justify-center rounded-full bg-teal-100 font-bold text-teal-700"
    >
      {initial}
    </div>
  );
}

export function Badge({ tone = 'slate', children }: { tone?: 'slate' | 'teal' | 'amber' | 'red'; children: ReactNode }) {
  const tones = {
    slate: 'bg-slate-100 text-slate-700',
    teal: 'bg-teal-100 text-teal-800',
    amber: 'bg-amber-100 text-amber-800',
    red: 'bg-red-100 text-red-700',
  };
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '';
  // Date-only strings (YYYY-MM-DD) are local dates, not UTC midnight.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  return d.toLocaleDateString(currentLocale(), { year: 'numeric', month: 'short', day: 'numeric' });
}
