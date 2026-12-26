// src/components/EventGuide.tsx — the organiser's path, in three steps:
// create an event, upload photos, share the link/QR.
import { Check, X } from 'lucide-react';
import { Button, cn } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

function Steps({ done, children }: { done: readonly boolean[]; children?: (step: number) => React.ReactNode }) {
  const { t } = useI18n();
  const current = done.indexOf(false);
  return (
    <ol className="space-y-3">
      {t.guide.steps.map((step, i) => (
        <li key={step.title} className="flex items-start gap-3" aria-current={i === current ? 'step' : undefined}>
          <span
            className={cn(
              'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold',
              done[i] || i === current ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-600',
            )}
          >
            {done[i] ? <Check size={15} strokeWidth={3} aria-label={t.guide.stepDone} /> : i + 1}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <p className={cn('text-sm font-semibold', done[i] ? 'text-slate-500' : 'text-slate-900')}>{step.title}</p>
            {!done[i] && <p className="text-sm text-slate-600">{step.body}</p>}
            {children?.(i)}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** For someone with no events yet: what is going to happen. */
export function HowItWorks() {
  return <Steps done={[false, false, false]} />;
}

/** Inside a new event: what is done and what comes next. Hidden once photos are up and it was shared. */
export default function EventGuide({
  hasPhotos,
  shared,
  onUpload,
  onShare,
  onDismiss,
}: {
  hasPhotos: boolean;
  shared: boolean;
  onUpload: () => void;
  onShare: () => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  // Photos are up: one line is enough, the photos themselves should be on screen.
  if (hasPhotos) {
    return (
      <section aria-label={t.guide.title} className="mb-4 flex max-w-3xl items-center gap-2 rounded-xl border border-teal-200 bg-white py-1 pe-1 ps-3">
        <p className="min-w-0 flex-1 text-sm font-semibold text-slate-900">{t.guide.next}</p>
        <Button className="min-h-11 shrink-0" onClick={onShare}>{t.guide.share}</Button>
        <button type="button" onClick={onDismiss} aria-label={t.guide.dismiss} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100">
          <X size={18} />
        </button>
      </section>
    );
  }
  return (
    <section aria-labelledby="event-guide" className="mb-6 max-w-3xl rounded-2xl border border-teal-200 bg-white p-4 shadow-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="event-guide" className="font-semibold text-slate-900">{t.guide.title}</h2>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t.guide.dismiss}
          className="-me-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
        >
          <X size={18} />
        </button>
      </div>
      <Steps done={[true, false, shared]}>
        {(step) =>
          step === 1 ? (
            <Button className="mt-2 min-h-11" onClick={onUpload}>{t.guide.upload}</Button>
          ) : step === 2 && !shared ? (
            // Sharing first is fine too, just not the suggested order.
            <Button variant="secondary" className="mt-2 min-h-11" onClick={onShare}>{t.guide.share}</Button>
          ) : null
        }
      </Steps>
    </section>
  );
}
