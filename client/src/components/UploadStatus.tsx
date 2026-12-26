// src/components/UploadStatus.tsx — uploads keep going on every page: this strip
// says how far they are and leads back to the event.
import { Link, useLocation } from 'react-router-dom';
import { AlertTriangle, UploadCloud, WifiOff } from 'lucide-react';
import { useUploads } from '@/hooks/useUploads';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

export default function UploadStatus() {
  const uploads = useUploads();
  const { t } = useI18n();
  const { pathname } = useLocation();
  if (!uploads.running && uploads.failed === 0) return null;
  if (pathname === '/upload') return null; // the full panel is on screen

  const target = uploads.items.find((i) => i.stage !== 'done') ?? uploads.items[0];
  const Icon = !uploads.running ? AlertTriangle : uploads.offline ? WifiOff : UploadCloud;
  return (
    <Link
      to={`/groups/${target.groupId}?upload=1`}
      className={cn(
        'mx-auto mb-4 block max-w-6xl rounded-xl px-4 py-3 text-sm font-medium',
        uploads.running && !uploads.offline ? 'bg-teal-50 text-teal-900 hover:bg-teal-100' : 'bg-amber-50 text-amber-900 hover:bg-amber-100',
      )}
    >
      <span className="flex items-center gap-2">
        <Icon size={18} className="shrink-0" />
        <span className="flex-1">
          {t.upload.progress(uploads.done, uploads.total)}
          {uploads.failed > 0 && ` · ${t.upload.failedCount(uploads.failed)}`}
        </span>
        {uploads.running && uploads.secondsLeft !== null && <span className="text-xs font-normal">{t.upload.timeLeft(uploads.secondsLeft)}</span>}
      </span>
      {uploads.running && uploads.offline && <span className="mt-1 block text-xs font-normal">{t.upload.offline}</span>}
      {uploads.running && (
        <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-white">
          <span className={cn('block h-full transition-all', uploads.offline ? 'bg-amber-400' : 'bg-teal-500')} style={{ width: `${uploads.percent}%` }} />
        </span>
      )}
    </Link>
  );
}
