// src/pages/Home.tsx — dashboard
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, ChevronRight, Images, Plus, ScanFace, Upload, Users } from 'lucide-react';
import { Group, Photo, type PhotoWithGroup } from '@/api/entities';
import { useAuth } from '@/context/AuthContext';
import { useAsync } from '@/hooks/useAsync';
import { HowItWorks } from '@/components/EventGuide';
import { PhotoPreview } from '@/components/FullPhoto';
import PhotoGrid, { GridSkeleton } from '@/components/PhotoGrid';
import { EmptyState, ErrorBanner, PageHeader, Spinner } from '@/components/ui';
import { useActivity } from '@/hooks/useActivity';
import { useI18n } from '@/i18n/I18nProvider';

export default function Home() {
  const { profile } = useAuth();
  const { t } = useI18n();
  const recent = useAsync(() => Photo.listRecent(12), []);
  const mine = useAsync(() => Photo.listMine({ limit: 1 }), []);
  const groups = useAsync(() => Group.list(), []);
  // Someone new: explain the path instead of showing empty lists.
  const isNew = groups.data?.length === 0;
  // Until we know which page this is, show neither (it would swap under the finger).
  const known = !groups.loading;
  const [preview, setPreview] = useState<PhotoWithGroup | null>(null);
  const activity = useActivity();

  const actions = [
    { to: '/groups', label: t.home.myGroups, icon: Users },
    { to: '/upload', label: t.home.uploadPhotos, icon: Upload },
    { to: '/me/photos', label: t.home.photosOfMe, icon: Images },
  ];

  return (
    <div>
      <PageHeader
        docTitle={t.nav.home}
        title={t.home.greeting(profile?.full_name?.split(' ')[0] ?? '')}
        subtitle={t.home.subtitle}
      />

      {/* The organiser's first step, and the main action of the app. */}
      <section className="mb-6 rounded-2xl border border-teal-100 bg-white p-4 shadow-sm sm:p-5">
        {!known ? <Spinner /> : isNew ? <div className="mb-4"><HowItWorks /></div> : <p className="mb-3 text-sm text-slate-600">{t.home.newEventHint}</p>}
        <Link
          to="/groups?create=1"
          className="flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-6 text-base font-semibold text-white shadow-sm transition hover:bg-teal-800 sm:w-auto sm:max-w-xs"
        >
          <Plus size={22} /> {t.home.newEvent}
        </Link>
        {isNew && <p className="mt-3 text-sm text-slate-500">{t.home.joinHint}</p>}
      </section>

      {profile && !profile.face_enrolled_at && (
        <Link
          to="/profile"
          className="mb-6 flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900 transition hover:border-amber-300"
        >
          <ScanFace className="shrink-0" />
          <div className="text-sm">
            <p className="font-semibold">{t.home.setUpFaceTitle}</p>
            <p>{t.home.setUpFaceBody}</p>
          </div>
        </Link>
      )}

      {activity.byGroup.size > 0 && (
        <section className="mb-6 overflow-hidden rounded-2xl border border-teal-100 bg-white shadow-sm" aria-labelledby="whats-new">
          <h2 id="whats-new" className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 font-semibold text-slate-900">
            <Bell size={18} className="text-teal-700" /> {t.activity.title}
          </h2>
          <ul className="divide-y divide-slate-100">
            {[...activity.byGroup.values()].map((a) => (
              <li key={a.group_id}>
                <Link to={`/groups/${a.group_id}`} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-slate-50">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-slate-900">{a.group_name}</p>
                    <p className="text-sm text-slate-500">{t.activity.line(a.new_photos, a.new_photos_of_me)}</p>
                  </div>
                  <ChevronRight size={18} className="shrink-0 text-slate-400 rtl:-scale-x-100" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {known && !isNew && (
        <div className="mb-10 grid grid-cols-3 gap-3">
          {actions.map((a) => (
            <Link
              key={a.to}
              to={a.to}
              className="flex flex-col items-center gap-2 rounded-2xl border border-slate-200 bg-white px-2 py-4 text-center text-sm font-medium text-slate-700 shadow-sm transition hover:border-teal-400"
            >
              <a.icon size={22} />
              {a.label}
            </Link>
          ))}
        </div>
      )}

      {mine.data && mine.data.length > 0 && (
        <Link to="/me/photos" className="mb-8 flex min-h-11 items-center text-sm font-medium text-teal-700 hover:underline">
          {t.home.recognisedLink}
        </Link>
      )}

      {known && !isNew && (
        <>
          <h2 className="mb-4 text-xl font-bold text-slate-900">{t.home.recentPhotos}</h2>
          <ErrorBanner error={recent.error} onRetry={() => void recent.reload()} />
          {recent.loading ? (
            <GridSkeleton count={6} />
          ) : recent.error ? null : !recent.data?.length ? (
            <EmptyState icon={<Images size={40} />} title={t.home.noPhotosTitle}>
              {t.home.noPhotosBody}
            </EmptyState>
          ) : (
            <PhotoGrid
              photos={recent.data}
              caption={(p) => p.group?.name ?? null}
              onOpen={(p) => setPreview(p)}
            />
          )}
        </>
      )}

      {preview && <PhotoPreview photo={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
