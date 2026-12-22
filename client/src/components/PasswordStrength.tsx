// src/components/PasswordStrength.tsx — rules shown up front + a strength meter.
import { Check, Circle } from 'lucide-react';
import { cn } from '@/components/ui';
import { MIN_PASSWORD } from '@/lib/validate';
import { passwordChecks, passwordStrength } from '@/lib/passwordStrength';
import { useI18n } from '@/i18n/I18nProvider';

const BAR = ['bg-slate-200', 'bg-red-600', 'bg-amber-500', 'bg-teal-600', 'bg-teal-700'];

export default function PasswordStrength({ id, password, email }: { id?: string; password: string; email?: string }) {
  const { t } = useI18n();
  const strength = passwordStrength(password, email);
  const checks = passwordChecks(password, email);
  const rules: Array<[boolean, string]> = [
    [checks.length, t.password.ruleLength(MIN_PASSWORD)],
    [checks.mixed, t.password.ruleMixed],
    [checks.long, t.password.ruleLong],
    [checks.notPersonal && !!password, t.password.ruleNotPersonal],
  ];
  return (
    <div id={id} className="mt-2 space-y-2">
      <div className="flex items-center gap-2" aria-hidden>
        <div className="grid flex-1 grid-cols-4 gap-1">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className={cn('h-1.5 rounded-full', strength >= i ? BAR[strength] : 'bg-slate-200')} />
          ))}
        </div>
      </div>
      {/* Read once per change, politely, so typing isn't interrupted. */}
      <p className="text-xs font-medium text-slate-700" aria-live="polite">
        {password ? t.password.strength[strength] : t.password.rulesTitle}
      </p>
      <ul className="space-y-0.5 text-xs text-slate-600">
        {rules.map(([ok, text], i) => (
          <li key={text} className={cn('flex items-center gap-1.5', ok && 'text-teal-700')}>
            {ok ? <Check size={13} aria-hidden /> : <Circle size={9} className="mx-0.5" aria-hidden />}
            <span>
              {text}
              {i === 0 ? '' : ` ${t.password.recommended}`}
              <span className="sr-only">{ok ? ` (${t.password.met})` : ''}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
