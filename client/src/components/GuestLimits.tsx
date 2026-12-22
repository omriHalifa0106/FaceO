// src/components/GuestLimits.tsx — one quiet line telling a guest what needs an
// account, with the way to get one. Renders nothing for members.
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

export default function GuestLimits({ text, className }: { text: string; className?: string }) {
  const { isGuest } = useAuth();
  const { t } = useI18n();
  if (!isGuest) return null;
  return (
    <p className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600', className)}>
      <Lock size={15} className="shrink-0 text-slate-400" aria-hidden />
      <span>{text}</span>
      <Link to="/profile" className="inline-flex min-h-11 items-center font-semibold text-teal-800 underline-offset-2 hover:underline">
        {t.saveNudge.button}
      </Link>
    </p>
  );
}
