// src/pages/GroupDetails.tsx — one group/event: photos, people, members, invite, settings
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckSquare, Copy, Images, Link2, LogOut, MessageCircle, QrCode, RefreshCw, ScanFace, Share2, Trash2, Upload, UserCircle, Users } from 'lucide-react';
import { DEDUPABLE_FILTERS, Group, Photo } from '@/api/entities';
import { requestFaceScan } from '@/lib/faceRecognition';
import { useAsync } from '@/hooks/useAsync';
import { useWaitingPhotos } from '@/hooks/useWaitingPhotos';
import { usePaged } from '@/hooks/usePaged';
import { useGroupData } from '@/hooks/useGroupData';
import { useAuth } from '@/context/AuthContext';
import PhotoGrid, { GridSkeleton } from '@/components/PhotoGrid';
import UploadWatcher from '@/components/UploadWatcher';
import PhotoViewer from '@/components/PhotoViewer';
import UploadPanel from '@/components/UploadPanel';
import FaceThumb from '@/components/FaceThumb';
import DownloadPhotosButton from '@/components/DownloadPhotosButton';
import SelectionBar from '@/components/SelectionBar';
import LoadMore from '@/components/LoadMore';
import PossibleMatches from '@/components/PossibleMatches';
import EventGuide from '@/components/EventGuide';
import GuestAccountHint from '@/components/GuestAccountHint';
import GuestLimits from '@/components/GuestLimits';
import InviteQr from '@/components/InviteQr';
import PlanCard from '@/components/PlanCard';
import { HAS_PUBLIC_APP_URL } from '@/lib/appUrl';
import { isNativeApp } from '@/lib/native';
import { useSelection } from '@/hooks/useSelection';
import { useStoredFlag } from '@/hooks/useStoredFlag';
import { getActivity, markGroupSeen } from '@/lib/activity';
import { collectAllPages } from '@/lib/download';
import { GROUP_PAGE_SIZE as PAGE_SIZE, HIDE_SIMILAR_KEY, primeGroupPhotos, takePrimed } from '@/lib/firstPage';
import { GroupForm } from '@/pages/Groups';
import { Avatar, Badge, Button, Card, EmptyState, ErrorBanner, Modal, PageHeader, Spinner, SuccessBanner, cn, formatDate } from '@/components/ui';
import type { AppError } from '@/lib/result';
import { useI18n } from '@/i18n/I18nProvider';
import type { GroupPerson, MemberRole, Photo as PhotoRow, PhotoFilter, UUID } from '@/types';
import { memberName } from '@/lib/people';

const TABS = [
  { id: 'photos', icon: Images },
  { id: 'people', icon: UserCircle },
  { id: 'members', icon: Users },
  { id: 'invite', icon: Link2 },
] as const;
type TabId = (typeof TABS)[number]['id'] | 'settings';

const FILTERS: PhotoFilter[] = ['all', 'mine', 'with_others', 'no_faces'];
/** Only uploaders/admins can see others' removal requests; admins get a dedicated filter. */
const ADMIN_FILTERS: PhotoFilter[] = ['removal_requests'];

export default function GroupDetails() {
  const { groupId = '' } = useParams();
  // Set by the join page after a quick selfie: how many photos were linked.
  const linkedPhotos = (useLocation().state as { linkedPhotos?: number } | null)?.linkedPhotos;
  const [params, setParams] = useSearchParams();
  // Ask for the photos now, not after the event itself has loaded.
  useEffect(() => void primeGroupPhotos(groupId), [groupId]);
  const { group, members, guests, viewerContext, isAdmin } = useGroupData(groupId);
  // Guests (no account) see the photos only: no people, members, invite or settings.
  const isGuest = viewerContext?.isGuest ?? false;
  const tab = isGuest ? 'photos' : (params.get('tab') as TabId) || 'photos';
  const { t } = useI18n();
  const [shared, setShared] = useStoredFlag('faceo.eventShared', groupId);
  const [guideHidden, setGuideHidden] = useStoredFlag('faceo.eventGuideHidden', groupId);
  const back = (
    <Link to="/groups" className="mb-3 inline-flex min-h-11 items-center gap-1 text-sm text-slate-500 hover:text-teal-700">
      <ArrowLeft size={16} className="rtl:-scale-x-100" /> {t.groups.backToGroups}
    </Link>
  );

  if (group.loading && !group.data) return <Spinner label={t.groups.loadingOne} />;
  if (group.error || !group.data) {
    return (
      <div className="space-y-4">
        {back}
        <ErrorBanner error={group.error ?? t.groups.notFound} onRetry={() => void group.reload()} />
      </div>
    );
  }
  const g = group.data;

  const refreshCounts = () => {
    void group.reload();
    void guests.reload();
  };

  return (
    <div>
      {back}
      <PageHeader
        title={g.name}
        subtitle={
          <span className="flex flex-wrap gap-x-3">
            {g.event_date && <span>{formatDate(g.event_date)}</span>}
            {g.location && <span>{g.location}</span>}
            <span>{isGuest ? t.common.photos(g.photo_count) : t.groups.stats(g.member_count, g.photo_count)}</span>
          </span>
        }
        actions={isAdmin && <Button variant="secondary" onClick={() => setParams({ tab: 'settings' })}>{t.groups.settings}</Button>}
      />
      {linkedPhotos !== undefined && <div className="mb-5"><SuccessBanner>{t.face.saved(linkedPhotos)}</SuccessBanner></div>}
      {g.description && <p className="-mt-3 mb-5 max-w-3xl whitespace-pre-line text-sm text-slate-600">{g.description}</p>}
      {isGuest && (
        <div className="-mt-3 mb-5 max-w-3xl space-y-1">
          <p className="text-sm text-slate-600">{t.guest.accessNote}</p>
          <GuestLimits text={t.guestLimits.group} />
        </div>
      )}

      {/* Scrolls sideways on narrow phones, without a visible scrollbar. The baseline is
          an inset shadow: a border plus -mb-px tabs overflowed by 1px and showed a scrollbar. */}
      <div
        className={cn(
          'mb-6 flex gap-1 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-slate-200)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          isGuest && 'hidden',
        )}
      >
        {TABS.map((tabDef) => (
          <button
            key={tabDef.id}
            onClick={() => setParams({ tab: tabDef.id }, { replace: true })}
            className={cn(
              'flex min-h-11 items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium',
              tab === tabDef.id ? 'border-teal-600 text-teal-700' : 'border-transparent text-slate-500 hover:text-slate-800',
            )}
          >
            <tabDef.icon size={16} /> {t.groups.tabs[tabDef.id]}
          </button>
        ))}
      </div>

      {tab === 'photos' && g.my_role === 'owner' && !guideHidden && !(g.photo_count > 0 && (shared || g.member_count > 1)) && (
        <EventGuide
          hasPhotos={g.photo_count > 0}
          shared={shared || g.member_count > 1}
          onUpload={() => setParams({ tab: 'photos', upload: '1' })}
          onShare={() => setParams({ tab: 'invite' })}
          onDismiss={() => setGuideHidden(true)}
        />
      )}
      {tab === 'photos' && viewerContext && <PhotosTab groupId={groupId} groupName={g.name} context={viewerContext} onChanged={refreshCounts} />}
      {tab === 'people' && <PeopleTab groupId={groupId} />}
      {tab === 'members' && (
        <MembersTab groupId={groupId} myRole={g.my_role} members={members.data ?? []} error={members.error} onChanged={() => { void members.reload(); void group.reload(); }} />
      )}
      {tab === 'invite' && <InviteTab groupId={groupId} groupName={g.name} token={g.invite_token} isAdmin={isAdmin} onReset={() => void group.reload()} onShared={() => setShared(true)} />}
      {tab === 'settings' && isAdmin && <SettingsTab groupId={groupId} myRole={g.my_role} initial={g} onSaved={() => void group.reload()} />}
    </div>
  );
}

// =============================================================================
function PhotosTab({
  groupId,
  groupName,
  context,
  onChanged,
}: {
  groupId: UUID;
  groupName: string;
  context: NonNullable<ReturnType<typeof useGroupData>['viewerContext']>;
  onChanged: () => void;
}) {
  const [filter, setFilterState] = useState<PhotoFilter>('all');
  const selection = useSelection<PhotoRow>();
  const { profile, user } = useAuth();
  const setFilter = (f: PhotoFilter) => {
    selection.clear();
    setFilterState(f);
  };
  const [hideSimilarPref, setHideSimilar] = useStoredFlag(HIDE_SIMILAR_KEY, user?.id);
  const canDedupe = DEDUPABLE_FILTERS.includes(filter);
  const hideSimilar = hideSimilarPref && canDedupe;
  // Say what the switch did: "N similar shots hidden", or that none were found.
  const hiddenSimilar = useAsync(
    () => (hideSimilar ? Photo.countHiddenSimilar(groupId, filter) : Promise.resolve({ data: null, error: null })),
    [groupId, filter, hideSimilar],
  );
  const list = usePaged<PhotoRow>(
    async (page) => {
      const early = filter === 'all' && !page.offset && user ? await takePrimed(user.id, groupId, hideSimilar) : null;
      // Also when it failed: asking again right away would only hide the error for longer.
      return early ?? Photo.listByGroup(groupId, filter, page, { hideSimilar });
    },
    [groupId, filter, hideSimilar],
    PAGE_SIZE,
  );
  const photos = list.items;
  const [viewIndex, setViewIndex] = useState<number | null>(null);
  // ?upload=1 opens the upload dialog (the upload strip and other pages link to it).
  const [params, setParams] = useSearchParams();
  const uploadOpen = params.get('upload') === '1' && !context.isGuest;
  const setUploadOpen = (open: boolean) => setParams(open ? { tab: 'photos', upload: '1' } : { tab: 'photos' }, { replace: true });
  const [retrying, setRetrying] = useState(false);
  const [scanError, setScanError] = useState<AppError | null>(null);
  const { t } = useI18n();

  // What was new when I opened the photos; then mark it all seen.
  const [news] = useState(() => getActivity().byGroup.get(groupId) ?? null);
  useEffect(() => {
    void markGroupSeen(groupId);
  }, [groupId]);
  // The face service works in the background: patch photos it finished in
  // place (badges, thumbnails), and reload everything once none are left
  // (filters like "I'm in" depend on the new tags).
  const { replaceWhere } = list;
  const waiting = useWaitingPhotos(groupId, (ids) => {
    void Photo.getMany(ids).then((res) => {
      if (!res.data) return;
      const fresh = new Map(res.data.map((p) => [p.id, p]));
      replaceWhere((p) => fresh.get(p.id));
    });
  });
  const waitingCount = waiting.pending.length;
  // A thumbnail can be ready before the faces are: show it as soon as a poll sees it.
  const waitingRows = waiting.pending;
  useEffect(() => {
    const ready = new Map(waitingRows.filter((p) => p.thumb_key).map((p) => [p.id, p]));
    if (ready.size) replaceWhere((p) => (p.thumb_key ? undefined : ready.get(p.id)));
  }, [waitingRows, replaceWhere]);
  const wasWaiting = useRef(false);
  useEffect(() => {
    if (wasWaiting.current && waitingCount === 0) {
      void list.reload();
      onChanged();
    }
    wasWaiting.current = waitingCount > 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the count changes
  }, [waitingCount]);

  const refresh = () => {
    void list.reload();
    void waiting.reload();
    onChanged();
  };

  // The upload keeps running with the dialog closed: show photos as they arrive
  // (only near the top; replacing a long scrolled list would make it jump).
  const onUploadProgress = () => {
    if (photos.length > PAGE_SIZE) return;
    void list.reload();
    void waiting.reload();
  };

  const retryFailed = async () => {
    setRetrying(true);
    setScanError(null);
    for (const photo of waiting.failed) {
      const res = await requestFaceScan(photo.id);
      if (res.error) {
        setScanError(res.error);
        break;
      }
    }
    setRetrying(false);
    void waiting.reload();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Chips scroll sideways on phones instead of wrapping into several rows. */}
        <div className="-mx-4 flex w-[calc(100%+2rem)] gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:w-auto sm:flex-wrap sm:px-0 sm:pb-0">
          {[...FILTERS, ...(context.myRole === 'member' || context.isGuest ? [] : ADMIN_FILTERS)].map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cn(
                'shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium transition',
                filter === f ? 'bg-teal-700 text-white' : 'border border-slate-200 bg-white text-slate-600 hover:border-teal-400',
              )}
            >
              {t.photos.filters[f]}
            </button>
          ))}
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {photos.length > 0 && (
            <Button variant="secondary" className="flex-1 sm:flex-none" onClick={() => selection.start()}>
              <CheckSquare size={16} /> {t.select.start}
            </Button>
          )}
          {filter !== 'removal_requests' && (
            <DownloadPhotosButton
              key={`${filter}-${hideSimilar}`}
              className="flex-1 sm:flex-none"
              label={t.download.groupButton[filter]}
              zipName={t.download.groupZip(groupName, filter)}
              load={() => collectAllPages((page) => Photo.listByGroup(groupId, filter, page, { hideSimilar }))}
              // Nothing in this filter: nothing to download.
              disabled={!list.loading && photos.length === 0}
            />
          )}
          {!context.isGuest && (
            <Button className="flex-1 sm:flex-none" onClick={() => setUploadOpen(true)}><Upload size={16} /> {t.photos.upload}</Button>
          )}
        </div>
      </div>

      {canDedupe && (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            className="h-4 w-4 accent-teal-600"
            checked={hideSimilarPref}
            onChange={(e) => {
              selection.clear();
              setHideSimilar(e.target.checked);
            }}
          />
          {t.photos.hideSimilar}
        </label>
      )}
      {hideSimilar && hiddenSimilar.data !== null && hiddenSimilar.data !== undefined && (
        <p className="-mt-3 text-xs text-slate-500" role="status">
          {hiddenSimilar.data > 0 ? t.photos.similarHidden(hiddenSimilar.data) : t.photos.noSimilarFound}
        </p>
      )}

      {context.isGuest && <GuestAccountHint groupId={groupId} />}

      {news && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-teal-100 bg-teal-50/60">
          <p className="text-sm font-medium text-teal-900">{t.activity.line(news.new_photos, news.new_photos_of_me)}</p>
          {news.new_photos_of_me > 0 && filter !== 'mine' && (
            <Button variant="secondary" onClick={() => setFilter('mine')}>{t.activity.showMine}</Button>
          )}
        </Card>
      )}

      {waitingCount > 0 && (
        <Card className="flex items-center gap-2 border-teal-100 bg-teal-50/60 text-sm text-teal-900">
          <ScanFace size={18} className="shrink-0 animate-pulse" />
          {t.photos.findingFaces(waitingCount)}
        </Card>
      )}
      {waiting.failed.length > 0 && !context.isGuest && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-amber-100 bg-amber-50/60">
          <div className="flex items-center gap-2 text-sm text-amber-900">
            <ScanFace size={18} className="shrink-0" />
            {t.photos.scanFailed(waiting.failed.length)}
          </div>
          <Button variant="secondary" loading={retrying} onClick={() => void retryFailed()}>
            <RefreshCw size={15} /> {t.photos.tryAgain}
          </Button>
        </Card>
      )}
      <ErrorBanner error={scanError || list.error} onRetry={list.error ? () => void list.reload() : undefined} />

      <UploadWatcher groupId={groupId} onProgress={onUploadProgress} onFinished={refresh} />
      {list.loading && photos.length === 0 ? (
        <GridSkeleton />
      ) : photos.length === 0 ? list.error ? null : (
        <EmptyState icon={<Images size={40} />} title={t.photos.emptyTitle[filter]}>
          {filter === 'mine' || filter === 'with_others'
            ? profile?.face_enrolled_at
              ? t.photos.emptyMineEnrolledHint
              : t.photos.emptyMineHint
            : filter === 'no_faces'
              ? t.photos.emptyNoFacesHint
              : filter === 'removal_requests'
                ? t.photos.emptyRemovalHint
                : context.isGuest
                  ? t.photos.emptyGuestHint
                  : t.photos.emptyUploadHint}
        </EmptyState>
      ) : (
        <>
          <PhotoGrid photos={photos} onOpen={(_, i) => setViewIndex(i)} selection={selection} />
          <LoadMore hasMore={list.hasMore} loading={list.loadingMore} error={list.moreError} onLoad={() => void list.loadMore()} />
        </>
      )}

      <PhotoViewer
        photos={photos}
        index={viewIndex}
        onIndexChange={setViewIndex}
        onClose={() => setViewIndex(null)}
        context={context}
        onChanged={(kind, photoId) => {
          if (kind === 'deleted') {
            list.removeWhere((p) => p.id === photoId);
            setViewIndex(null);
          }
          onChanged();
          void waiting.reload();
        }}
      />

      {filter === 'mine' && profile?.face_enrolled_at && !context.isGuest && <PossibleMatches key={groupId} groupId={groupId} onConfirmed={refresh} />}

      <SelectionBar selection={selection} visible={photos} zipName={t.download.selectedZip(groupName)} />

      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title={t.photos.uploadTitle}>
        <UploadPanel
          groupId={groupId}
          // Keep the dialog open only when something needs the user's attention.
          onUploaded={({ failed }) => failed === 0 && setUploadOpen(false)}
        />
      </Modal>
    </div>
  );
}

// =============================================================================
function PeopleTab({ groupId }: { groupId: UUID }) {
  const people = useAsync(() => Group.people(groupId), [groupId]);
  const { t } = useI18n();
  // Unnamed event guests come from SQL as "Guest N"; render them in the UI
  // language. A member with no name comes back as null.
  const displayName = (p: GroupPerson) => {
    if (!p.name) return memberName({ full_name: '', is_guest: p.is_guest }, t);
    const m = p.name.match(/^Guest (\d+)$/);
    return m ? t.common.guestName(Number(m[1])) : p.name;
  };
  if (people.loading) return <Spinner />;
  return (
    <div className="space-y-4">
      <ErrorBanner error={people.error} onRetry={() => void people.reload()} />
      {!people.data?.length ? (
        <EmptyState icon={<UserCircle size={40} />} title={t.people.emptyTitle}>
          {t.people.emptyBody}
        </EmptyState>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
          {people.data.map((p) => (
            <Link
              key={p.user_id ?? p.guest_id}
              to={`/groups/${groupId}/people/${p.kind}/${p.user_id ?? p.guest_id}`}
              className="flex flex-col items-center gap-2 rounded-2xl p-3 text-center transition hover:bg-white hover:shadow-sm"
            >
              {p.kind === 'member' && p.avatar_key ? (
                <Avatar name={displayName(p)} avatarKey={p.avatar_key} size={96} />
              ) : (
                <FaceThumb storageKey={p.sample_storage_key} thumbKey={p.sample_thumb_key} box={p.sample_box} size={96} alt={displayName(p)} className="rounded-full" />
              )}
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-800">{displayName(p)}</p>
                <p className="text-xs text-slate-500">{t.common.photos(p.photo_count)}</p>
              </div>
              {p.kind === 'guest' && <Badge tone="amber">{t.people.guestBadge}</Badge>}
              {p.kind === 'member' && p.is_guest && <Badge>{t.common.noAccount}</Badge>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// =============================================================================
function MembersTab({
  groupId,
  myRole,
  members,
  error,
  onChanged,
}: {
  groupId: UUID;
  myRole: MemberRole;
  members: ReturnType<typeof useGroupData>['members']['data'] & object;
  error: AppError | null;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<AppError | null>(null);
  const isAdmin = myRole === 'owner' || myRole === 'admin';
  const { t } = useI18n();

  const act = async (key: string, fn: () => Promise<{ error: AppError | null }>, after?: () => void) => {
    setBusy(key);
    setActionError(null);
    const res = await fn();
    setBusy(null);
    if (res.error) setActionError(res.error);
    else (after ?? onChanged)();
  };

  return (
    <div className="space-y-4">
      <ErrorBanner error={error || actionError} />
      <Card className="divide-y divide-slate-100 p-0">
        {members.map((m) => {
          const isMe = m.user_id === user?.id;
          const name = memberName(m.user, t);
          return (
            <div key={m.user_id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <Avatar name={name} avatarKey={m.user?.avatar_key} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 truncate text-sm font-medium text-slate-900">
                  <span className="truncate">{name}{isMe && ` (${t.common.you})`}</span>
                  {m.user?.is_guest && <Badge>{t.common.noAccount}</Badge>}
                </p>
                <p className="text-xs text-slate-500">
                  {t.members.joined(formatDate(m.joined_at))} · {m.user?.face_enrolled_at ? t.members.faceOn : t.members.faceOff}
                </p>
              </div>
              {myRole === 'owner' && !isMe ? (
                <select
                  value={m.role}
                  disabled={busy === m.user_id}
                  onChange={(e) => void act(m.user_id, () => Group.setMemberRole(groupId, m.user_id, e.target.value as MemberRole))}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm"
                >
                  <option value="member">{t.members.roles.member}</option>
                  <option value="admin">{t.members.roles.admin}</option>
                  <option value="owner">{t.members.roles.owner}</option>
                </select>
              ) : (
                <Badge tone={m.role === 'member' ? 'slate' : 'teal'}>{t.members.roles[m.role]}</Badge>
              )}
              {isAdmin && !isMe && m.role !== 'owner' && (
                <button
                  className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-600"
                  title={t.members.removeTitle}
                  disabled={busy === m.user_id}
                  onClick={() => window.confirm(t.members.removeConfirm(name)) && void act(m.user_id, () => Group.removeMember(groupId, m.user_id))}
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>
          );
        })}
      </Card>
      <Button
        variant="ghost"
        className="text-red-600 hover:bg-red-50"
        loading={busy === 'leave'}
        onClick={() =>
          window.confirm(t.members.leaveConfirm) &&
          void act('leave', () => Group.leave(groupId), () => navigate('/groups', { replace: true }))
        }
      >
        <LogOut size={16} className="rtl:-scale-x-100" /> {t.members.leave}
      </Button>
    </div>
  );
}

// =============================================================================
function InviteTab({
  groupId,
  groupName,
  token,
  isAdmin,
  onReset,
  onShared,
}: {
  groupId: UUID;
  groupName: string;
  token: string;
  isAdmin: boolean;
  onReset: () => void;
  /** The link was copied or sent, or the QR was shown. */
  onShared: () => void;
}) {
  const url = Group.inviteUrl(token);
  const { t } = useI18n();
  const [mode, setMode] = useState<'link' | 'qr'>('link');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      onShared();
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError({ message: t.invite.copyFailed, code: null });
    }
  };

  const reset = async () => {
    if (!window.confirm(t.invite.resetConfirm)) return;
    setBusy(true);
    const res = await Group.regenerateInvite(groupId);
    setBusy(false);
    if (res.error) setError(res.error);
    else onReset();
  };

  return (
    <Card className="max-w-2xl space-y-4">
      <p className="text-sm text-slate-600">{t.invite.body}</p>
      {/* Inside the app the page origin is https://localhost: links would lead nowhere. */}
      {isNativeApp && !HAS_PUBLIC_APP_URL && <ErrorBanner error={t.invite.noPublicUrl} />}
      <ErrorBanner error={error} />
      <div role="tablist" className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
        {(['link', 'qr'] as const).map((m) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            onClick={() => {
              setMode(m);
              if (m === 'qr') onShared();
            }}
            className={cn(
              'flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm font-medium transition',
              mode === m ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-600 hover:text-slate-900',
            )}
          >
            {m === 'link' ? <Link2 size={16} /> : <QrCode size={16} />} {t.invite.modes[m]}
          </button>
        ))}
      </div>
      {mode === 'qr' ? (
        <InviteQr url={url} groupName={groupName} />
      ) : (
        <>
        <div className="flex gap-2">
          <input readOnly dir="ltr" value={url} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm" />
          <Button onClick={() => void copy()}><Copy size={16} /> {copied ? t.invite.copied : t.invite.copy}</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* wa.me opens WhatsApp (app or web) with the message ready; the link gets a preview with the event name. */}
          <a
            href={`https://wa.me/?text=${encodeURIComponent(t.invite.whatsappText(groupName, url))}`}
            target="_blank"
            rel="noreferrer"
            onClick={onShared}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1ebe5b]"
          >
            <MessageCircle size={16} /> {t.invite.whatsapp}
          </a>
          {'share' in navigator && (
            <Button variant="secondary" onClick={() => void navigator.share({ title: t.invite.shareTitle, url }).then(onShared).catch(() => {})}>
              <Share2 size={16} /> {t.invite.share}
            </Button>
          )}
        </div>
        </>
      )}
      {isAdmin && (
        <Button variant="ghost" loading={busy} onClick={() => void reset()}>
          <RefreshCw size={16} /> {t.invite.reset}
        </Button>
      )}
    </Card>
  );
}

// =============================================================================
function SettingsTab({
  groupId,
  myRole,
  initial,
  onSaved,
}: {
  groupId: UUID;
  myRole: MemberRole;
  initial: Parameters<typeof GroupForm>[0]['initial'];
  onSaved: () => void;
}) {
  const navigate = useNavigate();
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const { t } = useI18n();

  const remove = async () => {
    if (!window.confirm(t.settings.deleteConfirm)) return;
    setDeleting(true);
    const res = await Group.remove(groupId);
    setDeleting(false);
    if (res.error) setError(res.error);
    else navigate('/groups', { replace: true });
  };

  return (
    <div className="max-w-xl space-y-6">
      <PlanCard groupId={groupId} />
      <Card>
        {saved && <div className="mb-4"><SuccessBanner>{t.common.saved}</SuccessBanner></div>}
        <GroupForm
          initial={initial}
          submitLabel={t.settings.saveChanges}
          onSubmit={async (v) => {
            const res = await Group.update(groupId, v);
            if (res.error) return res.error;
            setSaved(true);
            onSaved();
            return null;
          }}
        />
      </Card>
      {myRole === 'owner' && (
        <Card className="border-red-100">
          <h3 className="mb-1 font-semibold text-red-700">{t.settings.dangerZone}</h3>
          <p className="mb-4 text-sm text-slate-600">{t.settings.dangerBody}</p>
          <ErrorBanner error={error} />
          <Button variant="danger" loading={deleting} onClick={() => void remove()} className="mt-2"><Trash2 size={16} /> {t.settings.deleteGroup}</Button>
        </Card>
      )}
    </div>
  );
}
