// src/components/LoadMore.tsx — infinite scroll: loads the next page as the end
// of the list comes into view; the button stays as a fallback.
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

export default function LoadMore({ hasMore, loading, onLoad }: { hasMore: boolean; loading: boolean; onLoad: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const onLoadRef = useRef(onLoad);
  useEffect(() => {
    onLoadRef.current = onLoad;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore || loading || typeof IntersectionObserver === 'undefined') return;
    // Start ~1.5 screens early so scrolling rarely hits the end.
    const observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && onLoadRef.current(), {
      rootMargin: '150% 0px',
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading]);

  if (!hasMore) return null;
  return (
    <div ref={ref} className="mt-5 flex justify-center">
      <Button variant="secondary" loading={loading} onClick={onLoad}>{t.common.loadMore}</Button>
    </div>
  );
}
