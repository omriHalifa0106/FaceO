// src/components/PhotoViewer.tsx — full photo with face boxes and tag management
import { useCallback, useEffect, useRef, useState, type PointerEvent, type TouchEvent } from 'react';
import { ChevronLeft, ChevronRight, Download, EyeOff, ExternalLink, RefreshCw, Trash2, Undo2, UserMinus, UserPlus, UserX } from 'lucide-react';
import { Tag as TagApi, Photo as PhotoApi, PhotoHide } from '@/api/entities';
import { downloadSinglePhoto } from '@/lib/download';
import { markFace, requestFaceScan } from '@/lib/faceRecognition';
import { isNativeApp, saveToGallery } from '@/lib/native';
import { r2PublicUrl } from '@/lib/supabaseClient';
import { usePhotoDetails } from '@/hooks/usePhotoDetails';
import { Badge, Button, ErrorBanner, Modal, Spinner, SuccessBanner, cn, formatDate } from '@/components/ui';
import type { AppError } from '@/lib/result';
import GuestSavePrompt from '@/components/GuestSavePrompt';
import { memberName } from '@/lib/people';
import { useI18n } from '@/i18n/I18nProvider';
import type { Dict } from '@/i18n/en';
import type { EventGuest, FaceBox, GroupMember, MemberRole, Photo, TagWithPerson, UUID } from '@/types';

/** Smallest box (fraction of the photo) worth sending; the service also checks pixels. */
const MIN_MARK_SIZE = 0.02;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export interface ViewerContext {
  myUserId: UUID;
  myRole: MemberRole;
  members: GroupMember[];
  guests: EventGuest[];
  /** Guest without an account: sees only their own face, can only say "not me". */
  isGuest?: boolean;
}

function personLabel(tag: TagWithPerson, tr: Dict): string {
  if (tag.user) return memberName(tag.user, tr);
  if (tag.guest) return tag.guest.display_name || tr.common.guestName(tag.guest.guest_number);
  return tr.common.unknown;
}

export default function PhotoViewer<P extends Photo>({
  photos,
  index,
  onIndexChange,
  onClose,
  context,
  onChanged,
}: {
  photos: P[];
  index: number | null;
  onIndexChange: (i: number) => void;
  onClose: () => void;
  context: ViewerContext;
  /** Called after tags/photo changed so the parent can refresh lists. */
  onChanged: (kind: 'tags' | 'deleted', photoId: UUID) => void;
}) {
  const photo = index !== null ? photos[index] : null;
  const open = photo !== null;
  const [hoverTag, setHoverTag] = useState<UUID | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Last photo saved to the device from here: a guest then sees "save your account".
  const [savedPhotoId, setSavedPhotoId] = useState<UUID | null>(null);
  const [actionError, setActionErrorState] = useState<{ photoId: UUID; error: AppError } | null>(null);
  const [notice, setNoticeState] = useState<{ photoId: UUID; text: string } | null>(null);
  const { t: tr, dir } = useI18n();

  // Marking a face by hand: a box drawn on the photo (fractions of its size).
  // Keyed by photo id, so moving to another photo leaves marking mode.
  const [marking, setMarking] = useState<{ photoId: UUID; box: FaceBox | null } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);

  // Tags for this photo (cached; neighbours prefetched) — never the previous photo's.
  const details = usePhotoDetails(photo?.id ?? null, [
    index !== null ? photos[index - 1]?.id : null,
    index !== null ? photos[index + 1]?.id : null,
  ]);
  const tagList = details.data?.tags ?? [];
  const requestList = details.data?.requests ?? [];

  // Swipe: sideways = previous/next photo, down = close. Ignored for pinch-zoom.
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => {
    if (marking) return; // drawing a box, not swiping
    swipeStart.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      // Content flows right-to-left in RTL, so "next" is a swipe to the right there.
      const forward = dir === 'rtl' ? dx > 0 : dx < 0;
      if (forward) next();
      else prev();
    } else if (dy > 90 && dy > Math.abs(dx) * 1.5) {
      onClose();
    }
  };

  // Show face boxes only once THIS photo's image is on screen.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  // Warm the browser cache with the neighbouring originals.
  const prevKey = index !== null ? photos[index - 1]?.storage_key : undefined;
  const nextKey = index !== null ? photos[index + 1]?.storage_key : undefined;
  useEffect(() => {
    for (const key of [prevKey, nextKey]) {
      const src = r2PublicUrl(key);
      if (src) new Image().src = src;
    }
  }, [prevKey, nextKey]);

  const prev = useCallback(() => index !== null && index > 0 && onIndexChange(index - 1), [index, onIndexChange]);
  const next = useCallback(
    () => index !== null && index < photos.length - 1 && onIndexChange(index + 1),
    [index, photos.length, onIndexChange],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'SELECT') return;
      // In RTL the "next" photo is to the left.
      const forward = dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
      const back = dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === back) prev();
      if (e.key === forward) next();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, prev, next, dir]);

  if (!photo) return null;

  const url = r2PublicUrl(photo.storage_key) ?? '';
  const thumbUrl = r2PublicUrl(photo.thumb_key);
  const imageReady = loadedUrl === url;
  const markMode = marking?.photoId === photo.id ? marking : null;
  const draft = markMode?.box ?? null;
  const draftOk = !!draft && draft.w >= MIN_MARK_SIZE && draft.h >= MIN_MARK_SIZE;

  const pointAt = (e: PointerEvent) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    return { x: clamp01((e.clientX - rect.left) / rect.width), y: clamp01((e.clientY - rect.top) / rect.height) };
  };
  const onMarkDown = (e: PointerEvent<HTMLDivElement>) => {
    const pt = pointAt(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = pt;
    setMarking({ photoId: photo.id, box: { x: pt.x, y: pt.y, w: 0, h: 0 } });
  };
  const onMarkMove = (e: PointerEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    const pt = start && pointAt(e);
    if (!start || !pt) return;
    setMarking({
      photoId: photo.id,
      box: { x: Math.min(start.x, pt.x), y: Math.min(start.y, pt.y), w: Math.abs(pt.x - start.x), h: Math.abs(pt.y - start.y) },
    });
  };
  const onMarkUp = () => {
    dragStart.current = null;
  };
  const setActionError = (error: AppError | null) => setActionErrorState(error ? { photoId: photo.id, error } : null);
  const setNotice = (text: string | null) => setNoticeState(text ? { photoId: photo.id, text } : null);
  const currentError = actionError?.photoId === photo.id ? actionError.error : null;
  const currentNotice = notice?.photoId === photo.id ? notice.text : null;
  const isAdmin = context.myRole === 'owner' || context.myRole === 'admin';
  // Guests only see their own face (RLS) and can only say "not me".
  const isGuest = context.isGuest ?? false;
  const canDeletePhoto = isAdmin || photo.uploaded_by === context.myUserId;
  const taggedUserIds = new Set(tagList.map((t) => t.user_id).filter(Boolean));

  const run = async (key: string, action: () => Promise<{ error: AppError | null }>, after: 'tags' | 'deleted' | 'none' = 'tags') => {
    setBusy(key);
    setActionError(null);
    setNotice(null);
    const res = await action();
    setBusy(null);
    if (res.error) {
      setActionError(res.error);
      return;
    }
    if (after === 'none') return;
    if (after === 'tags') await details.refresh();
    onChanged(after, photo.id);
  };

  const myRequest = requestList.find((r) => r.user_id === context.myUserId) ?? null;
  // "Not me" only makes sense where the matcher actually put me.
  const myTag = tagList.find((t) => t.user_id === context.myUserId) ?? null;

  const onNotMe = (tag: TagWithPerson) => {
    if (!window.confirm(tr.viewer.notMeConfirm)) return;
    void run(tag.id, async () => {
      const res = await TagApi.rejectMine(tag.id);
      if (!res.error) setNotice(tr.viewer.notMeDone);
      return res;
    });
  };
  const otherRequests = requestList.filter((r) => r.user_id !== context.myUserId);

  const onHideMe = () => {
    if (
      !window.confirm(
        tr.viewer.hideMeConfirm,
      )
    )
      return;
    void run('hide', () => PhotoHide.hideMe(photo.id));
  };

  const onAssign = (tag: TagWithPerson, value: string) => {
    if (value === '__new') return run(tag.id, () => TagApi.splitToNewGuest(tag.id));
    if (value === '__none') return run(tag.id, () => TagApi.assign(tag.id, null));
    const [kind, id] = value.split(':');
    return run(tag.id, async () => {
      const res = await TagApi.assign(tag.id, kind === 'u' ? { userId: id } : { guestId: id });
      // Tagging yourself teaches the matcher; tell the user what it found.
      if (!res.error && kind === 'u' && id === context.myUserId) {
        setNotice(tr.viewer.learned(res.data));
      }
      return res;
    });
  };

  const onSaveMark = () => {
    if (!draft || !draftOk) return;
    const box = {
      x: Math.round(draft.x * 1e4) / 1e4,
      y: Math.round(draft.y * 1e4) / 1e4,
      w: Math.round(draft.w * 1e4) / 1e4,
      h: Math.round(draft.h * 1e4) / 1e4,
    };
    void run('mark', async () => {
      const res = await markFace(photo.id, box);
      if (!res.error) {
        setMarking(null);
        setNotice(res.data.detected ? tr.viewer.markDoneDetected : tr.viewer.markDoneBox);
      }
      return res;
    });
  };

  const onRetryScan = () =>
    void run(
      'retry',
      async () => {
        const res = await requestFaceScan(photo.id);
        if (!res.error) {
          setNotice(tr.viewer.retryQueued);
          onChanged('tags', photo.id);
        }
        return res;
      },
      'none',
    );

  const onDeletePhoto = () => {
    if (!window.confirm(tr.viewer.deleteConfirm)) return;
    void run('delete', () => PhotoApi.remove(photo.id), 'deleted');
  };

  return (
    <Modal open={open} onClose={onClose} wide fullScreenMobile title={<span className="text-sm text-slate-500">{formatDate(photo.created_at)}</span>}>
      <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
        {/* Photo with face boxes */}
        <div
          // lg: don't stretch to the (possibly long) faces list, and stay in view while it scrolls
          className="relative -mx-5 -mt-5 flex touch-pan-y items-center justify-center bg-slate-900 sm:mx-0 sm:mt-0 sm:rounded-xl lg:sticky lg:top-0 lg:self-start"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          <div ref={frameRef} className="relative inline-block select-none">
            {!imageReady && thumbUrl && (
              <img src={thumbUrl} alt="" className="block h-[70vh] max-h-[70vh] max-w-full object-contain blur-[1px]" />
            )}
            <img
              key={photo.id}
              src={url}
              alt=""
              onLoad={() => setLoadedUrl(url)}
              className={cn('block max-h-[70vh] max-w-full', !imageReady && (thumbUrl ? 'hidden' : 'invisible'))}
            />
            {imageReady && markMode && (
              <div
                className="absolute inset-0 z-10 cursor-crosshair touch-none bg-black/20"
                onPointerDown={onMarkDown}
                onPointerMove={onMarkMove}
                onPointerUp={onMarkUp}
                onPointerCancel={onMarkUp}
                aria-label={tr.viewer.markHint}
              >
                {draft && (
                  <div
                    className="absolute rounded-md border-2 border-dashed border-white shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                    style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%`, width: `${draft.w * 100}%`, height: `${draft.h * 100}%` }}
                  />
                )}
              </div>
            )}
            {imageReady && tagList.map((t) => (
              <div
                key={t.id}
                onMouseEnter={() => setHoverTag(t.id)}
                onMouseLeave={() => setHoverTag(null)}
                className={cn(
                  'absolute rounded-md border-2 transition',
                  t.user_id ? 'border-teal-400' : t.guest_id ? 'border-amber-300' : 'border-white/70',
                  hoverTag === t.id && 'ring-4 ring-white/60',
                )}
                style={{ left: `${t.box.x * 100}%`, top: `${t.box.y * 100}%`, width: `${t.box.w * 100}%`, height: `${t.box.h * 100}%` }}
              >
                <span className="absolute -top-6 left-0 whitespace-nowrap rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white">
                  {personLabel(t, tr)}
                </span>
              </div>
            ))}
          </div>
          {index! > 0 && (
            <button onClick={prev} className="absolute start-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 hover:bg-white" aria-label={tr.common.previous}>
              <ChevronLeft size={20} className="rtl:-scale-x-100" />
            </button>
          )}
          {index! < photos.length - 1 && (
            <button onClick={next} className="absolute end-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 hover:bg-white" aria-label={tr.common.next}>
              <ChevronRight size={20} className="rtl:-scale-x-100" />
            </button>
          )}
        </div>

        {/* Faces / tags */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-900">{tr.viewer.peopleInPhoto}</h3>
            {photo.face_status === 'failed' ? (
              <Badge tone="amber">{tr.viewer.scanFailed}</Badge>
            ) : photo.face_status !== 'done' ? (
              <Badge tone="amber">{tr.viewer.notScanned}</Badge>
            ) : isGuest ? null : (
              // A guest's tag list holds only their own face: the count would mislead.
              <Badge>{tr.common.faces(tagList.length)}</Badge>
            )}
          </div>
          {photo.face_status === 'failed' && !isGuest && (
            <Button variant="secondary" className="w-full" loading={busy === 'retry'} onClick={onRetryScan}>
              <RefreshCw size={15} /> {tr.viewer.retryScan}
            </Button>
          )}
          <ErrorBanner error={details.error || currentError} />
          {currentNotice && <SuccessBanner>{currentNotice}</SuccessBanner>}
          {!details.data && !details.error ? (
            <Spinner />
          ) : isGuest ? (
            // Guests see only their own tags (RLS): say so instead of an empty panel.
            <div className="space-y-1 text-sm text-slate-500">
              {tagList.length > 0 && <p className="font-medium text-slate-700">{tr.viewer.guestYouAreIn}</p>}
              <p>{tr.viewer.guestPeopleHidden}</p>
            </div>
          ) : tagList.length === 0 ? (
            <p className="text-sm text-slate-500">
              {photo.face_status === 'done' ? tr.viewer.noFacesFound : tr.viewer.notDetectedYet}
            </p>
          ) : (
            <ul className="space-y-2">
              {tagList.map((t) => {
                const canRemove = isAdmin || t.user_id === context.myUserId || photo.uploaded_by === context.myUserId;
                const current = t.user_id ? `u:${t.user_id}` : t.guest_id ? `g:${t.guest_id}` : '__none';
                return (
                  <li
                    key={t.id}
                    onMouseEnter={() => setHoverTag(t.id)}
                    onMouseLeave={() => setHoverTag(null)}
                    className={cn('rounded-xl border p-2', hoverTag === t.id ? 'border-teal-300 bg-teal-50/50' : 'border-slate-100')}
                  >
                    <div className="flex items-center gap-2">
                      <select
                        value={current}
                        disabled={busy === t.id}
                        onChange={(e) => void onAssign(t, e.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm"
                        aria-label={tr.people.whoIsThis}
                      >
                        <optgroup label={tr.viewer.optMembers}>
                          {context.members
                            .filter((m) => m.user_id === t.user_id || !taggedUserIds.has(m.user_id))
                            .map((m) => (
                              <option key={m.user_id} value={`u:${m.user_id}`}>
                                {memberName(m.user, tr)}
                                {m.user_id === context.myUserId ? ` (${tr.common.me})` : ''}
                              </option>
                            ))}
                        </optgroup>
                        <optgroup label={tr.viewer.optGuests}>
                          {context.guests.map((g) => (
                            <option key={g.id} value={`g:${g.id}`}>
                              {g.display_name || tr.common.guestName(g.guest_number)}
                            </option>
                          ))}
                        </optgroup>
                        <option value="__new">{tr.viewer.optNewGuest}</option>
                        <option value="__none">{tr.viewer.optUnknown}</option>
                      </select>
                      {canRemove && (
                        <button
                          onClick={() => void run(t.id, () => TagApi.remove(t.id))}
                          disabled={busy === t.id}
                          className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-600"
                          title={tr.viewer.removeTag}
                        >
                          <UserMinus size={16} />
                        </button>
                      )}
                    </div>
                    {t.source === 'auto' && t.match_distance != null && (
                      <p className="mt-1 text-[11px] text-slate-500">{tr.viewer.autoMatched(t.match_distance.toFixed(2))}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* A face the detector missed: box it by hand */}
          {photo.face_status === 'done' && details.data && !isGuest &&
            (markMode ? (
              <div className="space-y-2 rounded-xl border border-teal-100 bg-teal-50/60 p-3">
                <p className="text-sm text-teal-900">{tr.viewer.markHint}</p>
                <div className="flex gap-2">
                  <Button className="flex-1" disabled={!draftOk} loading={busy === 'mark'} onClick={onSaveMark}>
                    {tr.viewer.markSave}
                  </Button>
                  <Button variant="secondary" className="flex-1" disabled={busy === 'mark'} onClick={() => setMarking(null)}>
                    {tr.common.cancel}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="ghost"
                className="w-full text-sm"
                disabled={!imageReady}
                onClick={() => {
                  setActionError(null);
                  setNotice(null);
                  setMarking({ photoId: photo.id, box: null });
                }}
              >
                <UserPlus size={15} /> {tr.viewer.markFace}
              </Button>
            ))}

          {/* Hide me / removal requests */}
          {myRequest ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <span>{tr.viewer.youAskedRemoval}</span>
              <Button variant="ghost" className="py-1" loading={busy === 'unhide'} onClick={() => void run('unhide', () => PhotoHide.unhideMe(photo.id))}>
                <Undo2 size={15} className="rtl:-scale-x-100" /> {tr.viewer.undo}
              </Button>
            </div>
          ) : myTag ? (
            <div className="space-y-2 rounded-xl border border-teal-100 bg-teal-50/60 p-3">
              <p className="text-sm text-teal-900">{tr.viewer.youAreTagged}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" className="flex-1" loading={busy === myTag.id} onClick={() => onNotMe(myTag)}>
                  <UserX size={15} /> {tr.viewer.notMe}
                </Button>
                {!isGuest && (
                  <Button variant="secondary" className="flex-1" loading={busy === 'hide'} onClick={onHideMe}>
                    <EyeOff size={15} /> {tr.viewer.hideMe}
                  </Button>
                )}
              </div>
            </div>
          ) : isGuest ? null : (
            // Not recognised here: keep "hide me" available, but quiet.
            <button
              type="button"
              onClick={onHideMe}
              disabled={busy === 'hide'}
              className="flex min-h-11 w-full items-center justify-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800"
            >
              <EyeOff size={13} /> {tr.viewer.hideMe}
            </button>
          )}
          {canDeletePhoto && otherRequests.length > 0 && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              <p className="font-semibold">{tr.viewer.removalRequested}</p>
              <p className="mt-0.5">
                {tr.viewer.removalRequestedBody(otherRequests.map((r) => r.user?.full_name || tr.viewer.aMember).join(', '))}
              </p>
            </div>
          )}

          <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
            <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:border-teal-400">
              <ExternalLink size={15} /> {tr.viewer.original}
            </a>
            <Button
              variant="secondary"
              loading={busy === 'download'}
              onClick={() =>
                void run(
                  'download',
                  isNativeApp
                    ? async () => {
                        const res = await saveToGallery([photo]);
                        if (!res.error) {
                          setNotice(tr.download.savedToGallery(1, 0));
                          setSavedPhotoId(photo.id);
                        }
                        return res;
                      }
                    : async () => {
                        const res = await downloadSinglePhoto(photo);
                        if (!res.error) setSavedPhotoId(photo.id);
                        return res;
                      },
                  'none',
                )
              }
            >
              <Download size={15} /> {tr.download.single}
            </Button>
            {canDeletePhoto && (
              <Button variant="ghost" className="text-red-600 hover:bg-red-50" onClick={onDeletePhoto} loading={busy === 'delete'}>
                <Trash2 size={15} /> {tr.common.delete}
              </Button>
            )}
          </div>
          {savedPhotoId === photo.id && <GuestSavePrompt />}
        </div>
      </div>
    </Modal>
  );
}
