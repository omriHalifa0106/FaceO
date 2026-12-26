// src/components/LoadMore.tsx — infinite scroll: loads the next page as the end
// of the list comes into view; the button stays as a fallback.
import { useEffect, useRef } from 'react';
import type { AppError } from '@/lib/result';
import { Button, ErrorBanner } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

export default function LoadMore({
  hasMore,
  loading,
  error = null,
  onLoad,
}: {
  hasMore: boolean;
  loading: boolean;
  /** The last page failed: stop loading by itself (it would hammer the server) and offer a retry. */
  error?: AppError | null;
  onLoad: () => void;
}) {
  const failed = !!error;
  const ref = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const onLoadRef = useRef(onLoad);
  useEffect(() => {
    onLoadRef.current = onLoad;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore || loading || failed || typeof IntersectionObserver === 'undefined') return;
    // Start ~1.5 screens early so scrolling rarely hits the end.
    const observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && onLoadRef.current(), {
      rootMargin: '150% 0px',
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading, failed]);

  if (!hasMore) return null;
  if (error && !loading) return <div className="mt-5"><ErrorBanner error={error} onRetry={onLoad} /></div>;
  return (
    <div ref={ref} className="mt-5 flex justify-center">
      <Button variant="secondary" loading={loading} onClick={onLoad}>{t.common.loadMore}</Button>
    </div>
  );
}
