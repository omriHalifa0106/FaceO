// src/components/AccountCard.tsx — Profile: plans/upgrades and the user's data rights.
//
// Plans belong to a group (event), not to the account, so this only explains
// where to find them. With billing off (config/billing.ts) it only says that
// FaceO is free; no prices or upgrade links.
// Account deletion has no self-service backend yet; the Privacy Policy says
// to write to the contact address, so this offers exactly that.
import { Link } from 'react-router-dom';
import { Gem, Mail, UserX } from 'lucide-react';
import { Card } from '@/components/ui';
import { BILLING_ENABLED } from '@/config/billing';
import { LEGAL } from '@/config/legal';
import { useAuth } from '@/context/AuthContext';
import { useI18n } from '@/i18n/I18nProvider';

function mailto(to: string, subject: string, body: string) {
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export default function AccountCard() {
  const { t, lang } = useI18n();
  const { user } = useAuth();
  const contact = LEGAL.contactEmail;
  const pricing = LEGAL.pricing?.[lang];
  const linkCls = 'inline-flex min-h-11 items-center gap-2 font-semibold text-teal-700 underline-offset-2 hover:underline';

  return (
    <Card className="space-y-6">
      {!BILLING_ENABLED ? (
        <section>
          <h2 className="mb-2 flex items-center gap-2 font-semibold text-slate-900">
            <Gem size={18} className="text-teal-700" aria-hidden /> {t.account.freeTitle}
          </h2>
          <p className="text-sm text-slate-600">{t.account.freeBody}</p>
        </section>
      ) : (
        <section>
          <h2 className="mb-2 flex items-center gap-2 font-semibold text-slate-900">
            <Gem size={18} className="text-teal-700" aria-hidden /> {t.account.planTitle}
          </h2>
          <p className="text-sm text-slate-600">{t.account.planBody}</p>
          <p className="mt-2 text-sm text-slate-600">
            {pricing ?? <mark className="rounded bg-amber-100 px-1 text-amber-900">{t.legal.tbd('pricing')}</mark>}
          </p>
          <div className="mt-1 flex flex-wrap gap-x-6">
            <Link to="/groups" className={linkCls}>{t.account.seeGroups}</Link>
            {contact && (
              <a href={mailto(contact, t.account.upgradeSubject, '')} className={linkCls}>
                <Mail size={16} aria-hidden /> {t.account.upgradeContact}
              </a>
            )}
          </div>
        </section>
      )}

      <section className="border-t border-slate-100 pt-5">
        <h2 className="mb-2 flex items-center gap-2 font-semibold text-slate-900">
          <UserX size={18} className="text-slate-500" aria-hidden /> {t.account.dataTitle}
        </h2>
        <p className="text-sm text-slate-600">{t.account.dataBody}</p>
        {contact && (
          <div className="mt-1 flex flex-wrap gap-x-6">
            <a href={mailto(contact, t.account.copySubject, t.account.requestBody(user?.email ?? ''))} className={linkCls}>
              {t.account.requestCopy}
            </a>
            <a
              href={mailto(contact, t.account.deleteSubject, t.account.requestBody(user?.email ?? ''))}
              className="inline-flex min-h-11 items-center font-semibold text-red-700 underline-offset-2 hover:underline"
            >
              {t.account.requestDelete}
            </a>
          </div>
        )}
        <p className="mt-1 text-xs text-slate-500">{t.account.deleteNote}</p>
      </section>
    </Card>
  );
}
