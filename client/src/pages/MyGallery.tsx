// src/pages/MyGallery.tsx — every photo (all groups) where the current user was recognised
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckSquare, Images, ScanFace } from 'lucide-react';
import { Photo, PossibleMatches as MatchesApi, type PhotoWithGroup } from '@/api/entities';
import { useAsync } from '@/hooks/useAsync';
import { resolveMyGuestTags } from '@/lib/guestResolution';
import { useAuth } from '@/context/AuthContext';
import { usePaged } from '@/hooks/usePaged';
import PhotoGrid from '@/components/PhotoGrid';
import DownloadPhotosButton from '@/components/DownloadPhotosButton';
import SelectionBar from '@/components/SelectionBar';
import LoadMore from '@/components/LoadMore';
import PossibleMatches from '@/components/PossibleMatches';
import GuestAccountHint from '@/components/GuestAccountHint';
import { useSelection } from '@/hooks/useSelection';
import { useStoredFlag } from '@/hooks/useStoredFlag';
import { collectAllPages } from '@/lib/download';
import { Button, EmptyState, ErrorBanner, PageHeader, Spinner, SuccessBanner, cn } from '@/components/ui';
import { r2PublicUrl } from '@/lib/supabaseClient';
import type { AppError } from '@/lib/result';
import { useBackHandler } from '@/hooks/useBackHandler';
import { useI18n } from '@/i18n/I18nProvider';

const PAGE_SIZE = 60;
/** "Maybe you?" counts at the "more" level of PossibleMatches; above the cap it shows "99+". */
const MAYBE_MAX_DISTANCE = 0.65;
const MAYBE_COUNT_CAP = 99;

export default function MyGallery() {
  const { profile, user, isGuest } = useAuth();
  const { t } = useI18n();
  const [best, setBest] = useStoredFlag('faceo.gallery.bestFirst', user?.id);
  const list = usePaged<PhotoWithGroup>((page) => Photo.listMine(page, { best }), [best], PAGE_SIZE);
  const photos = list.items;
  // Two tabs: the photos I'm recognised in, and "Maybe you?" (near misses to review).
  const [params, setParams] = useSearchParams();
  const canReview = !!profile?.face_enrolled_at && !isGuest;
  const tab = canReview && params.get('tab') === 'maybe' ? 'maybe' : 'mine';
  const mineCount = useAsync(() => Photo.countMine(), []);
  // Same search the "Maybe you?" tab starts with; only its size is used here.
  const maybeCount = useAsync(
    () => (canReview ? MatchesApi.list(null, MAYBE_MAX_DISTANCE, { limit: MAYBE_COUNT_CAP + 1, offset: 0 }) : Promise.resolve({ data: [], error: null })),
    [canReview],
  );
  const reloadCounts = () => {
    void mineCount.reload();
    void maybeCount.reload();
  };
  const [preview, setPreview] = useState<string | null>(null);
  useBackHandler(!!preview, () => setPreview(null));
  const selection = useSelection<PhotoWithGroup>();
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  const searchAgain = async () => {
    setSearching(true);
    setError(null);
    const res = await resolveMyGuestTags();
    setSearching(false);
    if (res.error) return setError(res.error);
    setMessage(t.gallery.foundMore(res.data));
    if (res.data > 0) {
      void list.reload();
      reloadCounts();
    }
  };

  return (
    <div>
      <PageHeader
        title={t.gallery.title}
        subtitle={mineCount.data != null ? `${t.gallery.subtitle} ${t.gallery.count(mineCount.data)}` : t.gallery.subtitle}
        actions={
          <>
            {profile?.face_enrolled_at && (
              <Button variant="secondary" loading={searching} onClick={() => void searchAgain()}>
                <ScanFace size={16} /> {t.gallery.searchAgain}
              </Button>
            )}
            {photos.length > 0 && (
              <Button variant="secondary" onClick={() => selection.start()}>
                <CheckSquare size={16} /> {t.select.start}
              </Button>
            )}
            {photos.length > 0 && (
              <DownloadPhotosButton
                variant="primary"
                label={t.download.allMyPhotos}
                zipName={t.download.zipAll}
                load={() => collectAllPages((page) => Photo.listMine(page))}
              />
            )}
          </>
        }
      />
      {!profile?.face_enrolled_at && (
        <div className="mb-5">
          <EmptyState icon={<ScanFace size={40} />} title={t.gallery.notSetUpTitle}>
            <Link to="/profile" className="font-semibold text-teal-600 hover:underline">{t.gallery.notSetUpLink}</Link> {t.gallery.notSetUpRest}
          </EmptyState>
        </div>
      )}
      {isGuest && <div className="mb-5"><GuestAccountHint /></div>}
      {canReview && (
        <div role="tablist" aria-label={t.gallery.title} className="mb-5 flex gap-1 border-b border-slate-200">
          {(['mine', 'maybe'] as const).map((id) => {
            const n = id === 'mine' ? mineCount.data : maybeCount.data?.length;
            return (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => {
                  selection.clear();
                  setParams(id === 'maybe' ? { tab: 'maybe' } : {}, { replace: true });
                }}
                className={cn(
                  '-mb-px flex min-h-11 items-center gap-2 border-b-2 px-4 text-sm font-medium transition',
                  tab === id ? 'border-teal-600 text-teal-800' : 'border-transparent text-slate-600 hover:text-slate-900',
                )}
              >
                {id === 'mine' ? t.gallery.tabMine : t.gallery.tabMaybe}
                {n != null && n > 0 && (
                  <span className={cn('rounded-full px-2 text-xs font-semibold leading-5', id === 'maybe' ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700')}>
                    {n > MAYBE_COUNT_CAP ? `${MAYBE_COUNT_CAP}+` : n}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {tab === 'maybe' ? (
        <PossibleMatches
          groupId={null}
          initialLevel="more"
          onConfirmed={() => {
            void list.reload();
            reloadCounts();
          }}
        />
      ) : (
      <>
      {photos.length > 1 && (
        <div className="mb-4 flex gap-2" role="group" aria-label={t.gallery.sortLabel}>
          {([false, true] as const).map((b) => (
            <button
              key={String(b)}
              onClick={() => {
                selection.clear();
                setBest(b);
              }}
              aria-pressed={best === b}
              className={cn(
                'rounded-full px-4 py-2 text-sm font-medium transition',
                best === b ? 'bg-teal-600 text-white' : 'border border-slate-200 bg-white text-slate-600 hover:border-teal-400',
              )}
            >
              {b ? t.gallery.sortBest : t.gallery.sortRecent}
            </button>
          ))}
        </div>
      )}
      <ErrorBanner error={error || list.error} />
      {message && <div className="mb-4"><SuccessBanner>{message}</SuccessBanner></div>}

      {list.loading ? (
        <Spinner />
      ) : photos.length === 0 ? (
        profile?.face_enrolled_at && (
          <EmptyState icon={<Images size={40} />} title={t.gallery.emptyTitle}>
            {t.gallery.emptyBody}
          </EmptyState>
        )
      ) : (
        <>
          <PhotoGrid
            photos={photos}
            caption={(p) => p.group?.name ?? null}
            onOpen={(p) => setPreview(r2PublicUrl(p.storage_key))}
            selection={selection}
          />
          <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onLoad={() => void list.loadMore()} />
        </>
      )}

      </>
      )}

      <SelectionBar selection={selection} visible={photos} zipName={t.download.zipSelected} />

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setPreview(null)}>
          <img src={preview} alt="" className="max-h-full max-w-full rounded-xl" />
        </div>
      )}
    </div>
  );
}
