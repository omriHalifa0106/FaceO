// src/components/ui.tsx — small shared UI primitives (Tailwind)
/* eslint-disable react-refresh/only-export-components */
import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2, X } from 'lucide-react';
import { clsx } from 'clsx';
import { r2PublicUrl } from '@/lib/supabaseClient';
import { useBackHandler } from '@/hooks/useBackHandler';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import type { AppError } from '@/lib/result';
import { currentLocale, useI18n } from '@/i18n/I18nProvider';

export const cn = clsx;

// -----------------------------------------------------------------------------
type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  // teal-700: white on teal-600 is 3.7:1, under WCAG AA for 14px text (4.5:1); teal-700 is 5.4:1.
  // Disabled: slate-600 on slate-300 (5.1:1) instead of white on teal-300 (1.5:1).
  primary: 'bg-teal-700 text-white hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-600',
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

/**
 * A labelled form control. The single child (Input, TextArea, select) gets
 * aria-describedby for the hint and the error, and aria-invalid when there is
 * an error, so screen readers read them and the field is highlighted.
 */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  /** Inline error for this field (already translated). */
  error?: string | null;
  children: ReactNode;
}) {
  const id = useId();
  // The error usually restates the hint ("at least 8 characters"), so it replaces it.
  const showHint = hint && !error;
  const hintId = showHint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const child = isValidElement(children) ? (children as ReactElement<Record<string, unknown>>) : null;
  // Keep a description the control already points at (e.g. password rules below the field).
  const own = child?.props['aria-describedby'] as string | undefined;
  const describedBy = [errorId, hintId, own].filter(Boolean).join(' ') || undefined;
  const controlId = (child?.props.id as string | undefined) ?? `${id}-control`;
  const control = child
    ? cloneElement(child, {
        id: controlId,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
      })
    : children;
  // label/htmlFor rather than wrapping: a button inside the control (show
  // password) must not become part of the field's accessible name.
  return (
    <div>
      <label htmlFor={child ? controlId : undefined} className="mb-1 block text-sm font-medium text-slate-700">
        {label}
      </label>
      {control}
      {error && <FieldError id={errorId}>{error}</FieldError>}
      {showHint && <span id={hintId} className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </div>
  );
}

/** Red line under a control; give the control aria-describedby={id}. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <span id={id} className="mt-1 flex items-start gap-1 text-xs font-medium text-red-700">
      <AlertCircle size={14} className="mt-px shrink-0" aria-hidden />
      <span>{children}</span>
    </span>
  );
}

/** Move focus to the first field marked invalid (after React has rendered the errors). */
export function focusFirstInvalid(form: HTMLFormElement | null) {
  requestAnimationFrame(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
}

const CONTROL =
  'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/30 aria-[invalid=true]:border-red-500 aria-[invalid=true]:focus:ring-red-500/30';

/**
 * Emails, phone numbers, links and passwords are typed left to right even in
 * Hebrew, so they are also aligned to the left there (QA-14: right-aligned
 * LTR text looked broken).
 */
const LTR_TYPES = new Set(['email', 'tel', 'url', 'password']);

export function Input({ className, dir, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  const ltr = LTR_TYPES.has(rest.type ?? '');
  return <input {...rest} dir={dir ?? (ltr ? 'ltr' : undefined)} className={cn(CONTROL, ltr && 'text-left', className)} />;
}

/** Password field with a show/hide button (the button sits at the line's end in either language). */
export function PasswordInput({ className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const { t, dir } = useI18n();
  const [shown, setShown] = useState(false);
  // The input itself is always LTR, so pad the physical side the button is on.
  const side = dir === 'rtl' ? 'left-0' : 'right-0';
  return (
    <div className="relative">
      <Input {...rest} type={shown ? 'text' : 'password'} dir="ltr" className={cn('text-left', dir === 'rtl' ? 'pl-12' : 'pr-12', className)} />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? t.common.hidePassword : t.common.showPassword}
        aria-pressed={shown}
        className={cn('absolute top-0 flex h-full w-11 items-center justify-center rounded-xl text-slate-500 hover:text-slate-800', side)}
      >
        {shown ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
      </button>
    </div>
  );
}

export function TextArea({ className, ...rest }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cn(CONTROL, className)} />;
}

export function Spinner({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-slate-500" role="status">
      <Loader2 className="animate-spin" size={20} />
      <span className="text-sm">{label ?? t.common.loading}</span>
    </div>
  );
}

export function ErrorBanner({ error, onRetry }: { error: AppError | string | null | undefined; onRetry?: () => void }) {
  const { t, translateError } = useI18n();
  if (!error) return null;
  const message = typeof error === 'string' ? translateError(error) : translateError(error.message, error.code);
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

/** docTitle: the tab title, when the heading is not plain text (or not what the tab should say). */
export function PageHeader({
  title,
  subtitle,
  actions,
  docTitle,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  docTitle?: string | null;
}) {
  useDocumentTitle(docTitle ?? (typeof title === 'string' ? title : null));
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
