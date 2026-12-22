// src/pages/MyGallery.tsx — every photo (all groups) where the current user was recognised
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckSquare, Images, ScanFace } from 'lucide-react';
import { Photo, type PhotoWithGroup } from '@/api/entities';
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

export default function MyGallery() {
  const { profile, user, isGuest } = useAuth();
  const { t } = useI18n();
  const [best, setBest] = useStoredFlag('faceo.gallery.bestFirst', user?.id);
  const list = usePaged<PhotoWithGroup>((page) => Photo.listMine(page, { best }), [best], PAGE_SIZE);
  const photos = list.items;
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
    if (res.data > 0) void list.reload();
  };

  return (
    <div>
      <PageHeader
        title={t.gallery.title}
        subtitle={t.gallery.subtitle}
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

      {profile?.face_enrolled_at && !isGuest && (
        <div className="mt-6">
          <PossibleMatches groupId={null} onConfirmed={() => void list.reload()} />
        </div>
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
