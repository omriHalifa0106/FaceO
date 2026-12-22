// src/components/PlanCard.tsx — the group's plan, its limits and current usage.
// With billing off (config/billing.ts) it is just "usage": no plan name or upgrade link.
import { Gem } from 'lucide-react';
import { Group } from '@/api/entities';
import { useAsync } from '@/hooks/useAsync';
import { Card, ErrorBanner, cn, formatDate } from '@/components/ui';
import { BILLING_ENABLED } from '@/config/billing';
import { LEGAL } from '@/config/legal';
import { useI18n } from '@/i18n/I18nProvider';
import type { UUID } from '@/types';

function Meter({ label, used, max }: { label: string; used: number; max: number | null }) {
  const { t } = useI18n();
  const pct = max ? Math.min(100, (used / max) * 100) : 0;
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-2 text-sm">
        <span className="text-slate-600">{label}</span>
        <span className="font-medium text-slate-900">{max ? t.plan.usedOf(used, max) : t.plan.unlimited(used)}</span>
      </div>
      {max !== null && (
        <div className="h-2 overflow-hidden rounded-full bg-slate-100">
          <div className={cn('h-full transition-all', pct >= 90 ? 'bg-red-500' : pct >= 75 ? 'bg-amber-500' : 'bg-teal-500')} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

export default function PlanCard({ groupId }: { groupId: UUID }) {
  const { t } = useI18n();
  const usage = useAsync(() => Group.planUsage(groupId), [groupId]);
  const u = usage.data;
  return (
    <Card className="space-y-4">
      <h3 className="flex items-center gap-2 font-semibold text-slate-900">
        <Gem size={18} className="text-teal-700" /> {!BILLING_ENABLED ? t.plan.usageTitle : u ? t.plan.title(u.plan_id === 'free' ? t.plan.free : u.plan_name) : t.plan.loading}
      </h3>
      <ErrorBanner error={usage.error} onRetry={() => void usage.reload()} />
      {u && (
        <>
          <Meter label={t.plan.photos} used={u.photo_count} max={u.max_photos} />
          <Meter label={t.plan.members} used={u.member_count} max={u.max_members} />
          <ul className="space-y-1 text-sm text-slate-500">
            {u.plan_expires_at && <li>{t.plan.passEnds(formatDate(u.plan_expires_at))}</li>}
            <li>{u.storage_until ? t.plan.keptUntil(formatDate(u.storage_until)) : t.plan.keptForever}</li>
          </ul>
          {BILLING_ENABLED && LEGAL.contactEmail && (
            <a
              href={`mailto:${LEGAL.contactEmail}?subject=${encodeURIComponent(t.account.upgradeSubject)}`}
              className="inline-flex min-h-11 items-center text-sm font-semibold text-teal-700 underline-offset-2 hover:underline"
            >
              {t.plan.upgradeHint}
            </a>
          )}
        </>
      )}
    </Card>
  );
}
