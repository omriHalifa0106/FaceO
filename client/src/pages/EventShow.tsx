// src/pages/EventShow.tsx — /groups/:groupId/show: slideshow for a screen at the venue.
//
// A TV or laptop by the dance floor shows the event's photos one after
// another, next to a big invite QR ("scan, take a selfie, get your photos").
// New uploads jump the queue, so people see their photos minutes after they
// were taken. Photos with a removal request (visible to the uploader and
// admins) are left out: this screen is public.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Maximize2, Minimize2, X } from 'lucide-react';
import QRCode from 'qrcode';
import { Group, Photo } from '@/api/entities';
import { useAsync } from '@/hooks/useAsync';
import { r2PublicUrl } from '@/lib/supabaseClient';
import Logo from '@/components/Logo';
import { ErrorBanner, Spinner } from '@/components/ui';
import type { AppError } from '@/lib/result';
import type { Photo as PhotoRow } from '@/types';
import { useI18n } from '@/i18n/I18nProvider';

const SLIDE_MS = 7000;
const POLL_MS = 20000;
const MAX_PHOTOS = 500;

const urlOf = (p: PhotoRow) => r2PublicUrl(p.storage_key) ?? '';

export default function EventShow() {
  const { groupId = '' } = useParams();
  const { t } = useI18n();
  const group = useAsync(() => Group.get(groupId), [groupId]);
  const token = group.data?.invite_token ?? null;

  const [current, setCurrent] = useState<PhotoRow | null>(null);
  const [currentIsNew, setCurrentIsNew] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null); // id of the photo whose image finished loading
  const [count, setCount] = useState(0);
  const [error, setError] = useState<AppError | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [isFull, setIsFull] = useState(false);

  // Play order lives in refs: the timer reads them without re-rendering.
  const list = useRef<PhotoRow[]>([]); // all visible photos, newest first
  const cursor = useRef(0);
  const priority = useRef<PhotoRow[]>([]); // arrived since the show started: play next
  const known = useRef<Set<string> | null>(null);

  const refresh = useCallback(async () => {
    const [all, removal] = await Promise.all([
      Photo.listByGroup(groupId, 'all', { limit: MAX_PHOTOS }),
      Photo.listByGroup(groupId, 'removal_requests', { limit: MAX_PHOTOS }),
    ]);
    if (all.error) return setError(all.error);
    setError(null);
    const hidden = new Set((removal.data ?? []).map((p) => p.id));
    const visible = all.data.filter((p) => !hidden.has(p.id));
    const ids = new Set(visible.map((p) => p.id));

    if (known.current) {
      const fresh = visible.filter((p) => !known.current!.has(p.id)).reverse(); // oldest new one first
      priority.current = [...priority.current.filter((p) => ids.has(p.id)), ...fresh];
    }
    known.current = new Set([...(known.current ?? []), ...ids]);
    list.current = visible;
    setCount(visible.length);
  }, [groupId]);

  const advance = useCallback(() => {
    const next = priority.current.shift();
    if (next) {
      setCurrent(next);
      setCurrentIsNew(true);
      return;
    }
    const all = list.current;
    if (all.length === 0) return setCurrent(null);
    cursor.current = cursor.current % all.length;
    setCurrent(all[cursor.current]);
    setCurrentIsNew(false);
    cursor.current += 1;
  }, []);

  // First load, then poll for new uploads.
  useEffect(() => {
    let alive = true;
    const first = window.setTimeout(() => void refresh().then(() => alive && advance()), 0);
    const id = window.setInterval(() => void refresh(), POLL_MS);
    return () => {
      alive = false;
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [refresh, advance]);

  // Next slide; preload the one after so the switch is instant.
  useEffect(() => {
    const id = window.setInterval(advance, SLIDE_MS);
    return () => window.clearInterval(id);
  }, [advance]);
  useEffect(() => {
    const peek = priority.current[0] ?? list.current[cursor.current % Math.max(list.current.length, 1)];
    if (peek) new Image().src = urlOf(peek);
  }, [current]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void QRCode.toString(Group.inviteUrl(token), { type: 'svg', errorCorrectionLevel: 'M', margin: 1 }).then(
      (s) => !cancelled && setQr(s),
    );
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Keep the screen on for the whole show (where supported).
  useEffect(() => {
    if (!('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    void navigator.wakeLock.request('screen').then((l) => (lock = l)).catch(() => {});
    return () => void lock?.release().catch(() => {});
  }, []);

  useEffect(() => {
    const onChange = () => setIsFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const toggleFull = () =>
    document.fullscreenElement
      ? void document.exitFullscreen().catch(() => {})
      : void document.documentElement.requestFullscreen().catch(() => {});

  if (group.loading && !group.data) return <Spinner />;
  if (!group.data) return <div className="p-6"><ErrorBanner error={group.error} /></div>;

  return (
    <div className="fixed inset-0 grid grid-rows-[1fr_auto] bg-slate-950 text-white lg:grid-cols-[1fr_24rem] lg:grid-rows-1">
      {/* Photos */}
      <div className="relative min-h-0 overflow-hidden">
        {current ? (
          <img
            key={current.id}
            src={urlOf(current)}
            alt=""
            onLoad={() => setLoaded(current.id)}
            className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-700 ${loaded === current.id ? 'opacity-100' : 'opacity-0'}`}
          />
        ) : (
          <div className="flex h-full items-center justify-center p-8 text-center text-2xl text-slate-400">{t.show.waiting}</div>
        )}
        {current && currentIsNew && (
          <span className="absolute start-6 top-6 rounded-full bg-teal-500 px-4 py-1.5 text-lg font-bold shadow-lg">{t.show.newPhoto}</span>
        )}
        <div className="absolute end-4 top-4 flex gap-2 opacity-30 transition hover:opacity-100">
          <button onClick={toggleFull} className="rounded-full bg-black/50 p-3" aria-label={t.show.fullScreen}>
            {isFull ? <Minimize2 size={20} /> : <Maximize2 size={20} />}
          </button>
          <Link to={`/groups/${groupId}?tab=invite`} className="rounded-full bg-black/50 p-3" aria-label={t.show.exit}>
            <X size={20} />
          </Link>
        </div>
        {error && <div className="absolute inset-x-4 bottom-4"><ErrorBanner error={error} /></div>}
      </div>

      {/* Join panel */}
      <aside className="flex flex-col items-center justify-center gap-5 bg-white p-6 text-center text-slate-900 max-lg:flex-row max-lg:gap-6 max-lg:text-start">
        <div className="space-y-2 max-lg:order-2">
          <Logo />
          <h1 className="text-2xl font-bold leading-tight lg:text-3xl">{group.data.name}</h1>
          <p className="text-lg font-semibold text-teal-700">{t.show.scanTitle}</p>
          <p className="text-sm text-slate-600">{t.show.scanBody}</p>
        </div>
        {qr ? (
          // Generated locally from our own invite URL by the qrcode library: safe to inline.
          <div
            className="w-64 max-w-full shrink-0 max-lg:w-40 [&>svg]:h-auto [&>svg]:w-full"
            role="img"
            aria-label={t.invite.qrAlt}
            dangerouslySetInnerHTML={{ __html: qr }}
          />
        ) : (
          <div className="aspect-square w-64 animate-pulse rounded-xl bg-slate-100 max-lg:w-40" />
        )}
        <p className="text-xs text-slate-400 max-lg:hidden">{t.common.photos(count)}</p>
      </aside>
    </div>
  );
}
