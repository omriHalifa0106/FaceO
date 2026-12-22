// src/components/GuestSavePrompt.tsx — "save your account" at the moment it
// matters: right after a guest saved photos to their device. Renders nothing
// for members.
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useI18n } from '@/i18n/I18nProvider';

export default function GuestSavePrompt() {
  const { isGuest } = useAuth();
  const { t } = useI18n();
  if (!isGuest) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50/70 p-3">
      <p className="flex min-w-0 flex-1 items-start gap-2 text-sm text-teal-900">
        <ShieldCheck size={18} className="mt-0.5 shrink-0" /> {t.saveNudge.body}
      </p>
      <Link to="/profile" className="rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800">
        {t.saveNudge.button}
      </Link>
    </div>
  );
}
