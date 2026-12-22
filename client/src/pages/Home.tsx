// src/pages/Home.tsx — dashboard
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, ChevronRight, Images, Plus, ScanFace, Upload, Users } from 'lucide-react';
import { Photo } from '@/api/entities';
import { useAuth } from '@/context/AuthContext';
import { useAsync } from '@/hooks/useAsync';
import PhotoGrid from '@/components/PhotoGrid';
import { EmptyState, ErrorBanner, PageHeader, Spinner } from '@/components/ui';
import { r2PublicUrl } from '@/lib/supabaseClient';
import { useBackHandler } from '@/hooks/useBackHandler';
import { useActivity } from '@/hooks/useActivity';
import { useI18n } from '@/i18n/I18nProvider';

export default function Home() {
  const { profile } = useAuth();
  const { t } = useI18n();
  const recent = useAsync(() => Photo.listRecent(12), []);
  const mine = useAsync(() => Photo.listMine({ limit: 1 }), []);
  const [preview, setPreview] = useState<string | null>(null);
  useBackHandler(!!preview, () => setPreview(null));
  const activity = useActivity();

  const actions = [
    { to: '/groups?create=1', label: t.home.newEvent, icon: Plus, primary: true },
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

      <div className="mb-10 grid grid-cols-2 gap-3 md:grid-cols-4">
        {actions.map((a) => (
          <Link
            key={a.to}
            to={a.to}
            className={
              a.primary
                ? 'flex flex-col items-center gap-2 rounded-2xl bg-teal-700 px-4 py-5 text-sm font-medium text-white shadow-sm transition hover:bg-teal-800'
                : 'flex flex-col items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-5 text-sm font-medium text-slate-700 shadow-sm transition hover:border-teal-400'
            }
          >
            <a.icon size={22} />
            {a.label}
          </Link>
        ))}
      </div>

      {mine.data && mine.data.length > 0 && (
        <Link to="/me/photos" className="mb-8 flex min-h-11 items-center text-sm font-medium text-teal-700 hover:underline">
          {t.home.recognisedLink}
        </Link>
      )}

      <h2 className="mb-4 text-xl font-bold text-slate-900">{t.home.recentPhotos}</h2>
      <ErrorBanner error={recent.error} onRetry={() => void recent.reload()} />
      {recent.loading ? (
        <Spinner />
      ) : !recent.data?.length ? (
        <EmptyState icon={<Images size={40} />} title={t.home.noPhotosTitle}>
          {t.home.noPhotosBody}
        </EmptyState>
      ) : (
        <PhotoGrid
          photos={recent.data}
          caption={(p) => p.group?.name ?? null}
          onOpen={(p) => setPreview(r2PublicUrl(p.storage_key))}
        />
      )}

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setPreview(null)}>
          <img src={preview} alt="" className="max-h-full max-w-full rounded-xl" />
        </div>
      )}
    </div>
  );
}
