// src/components/FaceConsent.tsx — explicit, informed consent before any
// biometric processing (the DB refuses to store a face without it).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { giveFaceConsent } from '@/lib/faceRecognition';
import { useAuth } from '@/context/AuthContext';
import { Button, ErrorBanner } from '@/components/ui';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';

export default function FaceConsent({ className }: { className?: string }) {
  const { refreshProfile } = useAuth();
  const { t } = useI18n();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

  const consent = async () => {
    setBusy(true);
    setError(null);
    const res = await giveFaceConsent();
    if (res.error) {
      setBusy(false);
      setError(res.error);
      return;
    }
    await refreshProfile(); // the parent re-renders past this step
  };

  return (
    <div className={className ?? 'space-y-4'}>
      <ErrorBanner error={error} />
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 shrink-0 text-teal-700" />
        <div className="space-y-2 text-sm text-slate-600">
          <p className="font-semibold text-slate-800">{t.face.consentTitle}</p>
          <ul className="list-disc space-y-1 ps-5">
            {t.face.consentPoints.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          <Link to="/privacy" target="_blank" rel="noopener" className="inline-flex min-h-11 items-center font-medium text-teal-800 underline underline-offset-2">
            {t.face.consentMore}
          </Link>
        </div>
      </div>
      <label className="flex min-h-11 items-start gap-3 text-sm text-slate-700">
        <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        {t.face.consentCheckbox}
      </label>
      <Button className="w-full py-3 sm:w-auto" onClick={() => void consent()} disabled={!agreed} loading={busy}>
        <ShieldCheck size={16} /> {t.face.consentButton}
      </Button>
    </div>
  );
}
