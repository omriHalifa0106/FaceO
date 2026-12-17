// src/components/GuestAccountHint.tsx — "looks like you already have an account".
//
// For a guest whose face matches faces already tagged on a member with an
// account (they opened the invite without signing in). Generic on purpose:
// it never says who. Renders nothing for members or when there's no match.
import { Link } from 'react-router-dom';
import { UserCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useAsync } from '@/hooks/useAsync';
import { Card } from '@/components/ui';
import { guestLooksLikeMember } from '@/lib/guestResolution';
import { guestInvitePath } from '@/lib/guestInvite';
import type { UUID } from '@/types';
import { useI18n } from '@/i18n/I18nProvider';

export default function GuestAccountHint({ groupId }: { groupId?: UUID }) {
  const { isGuest, profile } = useAuth();
  const { t } = useI18n();
  // Only worth asking once the guest has a face profile.
  const ask = isGuest && !!profile?.face_enrolled_at;
  const hint = useAsync(
    () => (ask ? guestLooksLikeMember(groupId) : Promise.resolve({ data: false, error: null })),
    [ask, groupId],
  );
  if (!hint.data) return null;

  // Back to the invite after signing in, so the real account joins the event.
  const from = guestInvitePath() ?? (groupId ? `/groups/${groupId}` : '/');
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 border-sky-100 bg-sky-50/70">
      <div className="flex items-start gap-2 text-sm text-sky-900">
        <UserCheck size={18} className="mt-0.5 shrink-0" />
        <p>{t.guestHint.body}</p>
      </div>
      <Link
        to="/login"
        state={{ from }}
        className="rounded-xl border border-sky-200 bg-white px-4 py-2 text-sm font-semibold text-sky-800 hover:border-sky-400"
      >
        {t.guestHint.signIn}
      </Link>
    </Card>
  );
}
