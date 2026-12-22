// src/components/PossibleMatches.tsx — "Looking for more photos of you?"
// Shows faces just above the automatic-match threshold (poor light, profile,
// sunglasses) on demand, so the normal "I'm in" view stays clean. Each one can
// be confirmed (teaches the matcher) or dismissed (never suggested again).
import { useEffect, useRef, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { PossibleMatches as Api, Tag as TagApi } from '@/api/entities';
import { useAuth } from '@/context/AuthContext';
import { useBackHandler } from '@/hooks/useBackHandler';
import FaceThumb from '@/components/FaceThumb';
import { Card, ErrorBanner, Spinner, SuccessBanner, cn } from '@/components/ui';
import { r2PublicUrl } from '@/lib/supabaseClient';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';
import type { PossibleMatch, UUID } from '@/types';

/**
 * Sensitivity levels -> max cosine distance. Automatic tagging stops at 0.6
 * (face_match_threshold_v2); the server caps suggestions at 0.7.
 */
const LEVELS = [
  { id: 'off', max: 0 },
  { id: 'more', max: 0.65 },
  { id: 'max', max: 0.7 },
] as const;
type Level = (typeof LEVELS)[number]['id'];

/** Small faces look like mush in the 480px grid thumbnail: crop those from the original. */
const THUMB_OK_MIN_BOX = 0.15;

export default function PossibleMatches({
  groupId,
  onConfirmed,
  initialLevel,
}: {
  /** null = across all my groups */
  groupId: UUID | null;
  /** A face was confirmed as me: the caller should reload its "I'm in" list. */
  onConfirmed: () => void;
  /** Start searching right away at this level (its own tab) instead of waiting for a choice. */
  initialLevel?: Level;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const [level, setLevel] = useState<Level>('off');
  const [items, setItems] = useState<PossibleMatch[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<UUID | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<PossibleMatch | null>(null);
  useBackHandler(!!preview, () => setPreview(null));

  const requestId = useRef(0);
  const choose = async (next: Level) => {
    setLevel(next);
    setError(null);
    const max = LEVELS.find((l) => l.id === next)!.max;
    const id = ++requestId.current;
    if (!max) {
      setItems(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const res = await Api.list(groupId, max);
    if (id !== requestId.current) return; // a newer choice is loading
    setLoading(false);
    if (res.error) setError(res.error);
    else setItems(res.data);
  };

  useEffect(() => {
    if (initialLevel) void choose(initialLevel);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);

  const drop = (tagId: UUID) => setItems((prev) => prev?.filter((m) => m.tag_id !== tagId) ?? null);

  const confirm = async (m: PossibleMatch) => {
    if (!user) return;
    setBusy(m.tag_id);
    setError(null);
    const res = await TagApi.assign(m.tag_id, { userId: user.id });
    setBusy(null);
    if (res.error) return setError(res.error);
    drop(m.tag_id);
    setNotice(t.possible.confirmed(res.data));
    onConfirmed();
  };

  const dismiss = async (m: PossibleMatch) => {
    setBusy(m.tag_id);
    setError(null);
    const res = await Api.dismiss(m.tag_id);
    setBusy(null);
    if (res.error) return setError(res.error);
    drop(m.tag_id);
  };

  return (
    <Card className="space-y-4">
      <div className="flex items-start gap-3">
        <Search size={20} className="mt-0.5 shrink-0 text-teal-600" />
        <div>
          <h3 className="font-semibold text-slate-900">{t.possible.title}</h3>
          <p className="text-sm text-slate-500">{t.possible.body}</p>
        </div>
      </div>

      {/* Segmented control rather than a range slider: three big thumb targets. */}
      <div role="radiogroup" aria-label={t.possible.sensitivity} className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
        {LEVELS.map((l) => (
          <button
            key={l.id}
            role="radio"
            aria-checked={level === l.id}
            onClick={() => void choose(l.id)}
            className={cn(
              'min-h-11 rounded-lg px-2 text-sm font-medium transition',
              level === l.id ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-600 hover:text-slate-900',
            )}
          >
            {t.possible.levels[l.id]}
          </button>
        ))}
      </div>

      <ErrorBanner error={error} />
      {notice && <SuccessBanner>{notice}</SuccessBanner>}

      {loading ? (
        <Spinner />
      ) : items && items.length === 0 ? (
        <p className="text-center text-sm text-slate-500">{t.possible.none}</p>
      ) : items ? (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((m) => (
            <li key={m.tag_id} className="flex flex-col items-center gap-2 rounded-2xl border border-slate-100 p-2">
              <button type="button" onClick={() => setPreview(m)} aria-label={t.possible.viewPhoto} className="rounded-xl">
                <FaceThumb
                  storageKey={m.storage_key}
                  thumbKey={m.box.w >= THUMB_OK_MIN_BOX ? m.thumb_key : null}
                  box={m.box}
                  size={136}
                  alt={t.possible.faceAlt}
                  className="rounded-xl"
                />
              </button>
              <div className="grid w-full grid-cols-2 gap-1.5">
                <button
                  onClick={() => void dismiss(m)}
                  disabled={busy === m.tag_id}
                  aria-label={t.possible.no}
                  className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  <X size={16} /> {t.possible.no}
                </button>
                <button
                  onClick={() => void confirm(m)}
                  disabled={busy === m.tag_id}
                  aria-label={t.possible.yes}
                  className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-teal-600 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
                >
                  <Check size={16} /> {t.possible.yes}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4" onClick={() => setPreview(null)}>
          <div className="relative inline-block max-h-full max-w-full">
            <img src={r2PublicUrl(preview.storage_key) ?? ''} alt="" className="block max-h-[85vh] max-w-full rounded-xl" />
            {/* Which face we mean */}
            <div
              className="absolute rounded-md border-2 border-amber-300 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
              style={{ left: `${preview.box.x * 100}%`, top: `${preview.box.y * 100}%`, width: `${preview.box.w * 100}%`, height: `${preview.box.h * 100}%` }}
            />
          </div>
        </div>
      )}
    </Card>
  );
}
