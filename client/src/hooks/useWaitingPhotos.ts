// src/hooks/useWaitingPhotos.ts — a group's photos the face service hasn't finished.
//
// The server finds faces in the background (the app may even be closed). While
// photos are waiting and this page is visible, poll their status every few
// seconds and report the ones that finished, so the page can refresh them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Photo } from '@/api/entities';
import type { Photo as PhotoRow, UUID } from '@/types';

const POLL_MS = 5000;

export interface WaitingPhotos {
  /** Waiting for (or being processed by) the face service. */
  pending: PhotoRow[];
  /** The service gave up on these; a member can ask for another try. */
  failed: PhotoRow[];
  loaded: boolean;
  reload: () => Promise<void>;
}

export function useWaitingPhotos(groupId: UUID, onFinished: (photoIds: UUID[]) => void): WaitingPhotos {
  // Keyed by group, so switching groups never shows the previous group's photos.
  const [state, setState] = useState<{ groupId: UUID; rows: PhotoRow[] } | null>(null);
  const rows = state?.groupId === groupId ? state.rows : null;
  const groupRef = useRef(groupId);
  const previous = useRef<{ groupId: UUID; ids: Set<UUID> } | null>(null);
  const finishedRef = useRef(onFinished);
  useEffect(() => {
    groupRef.current = groupId;
    finishedRef.current = onFinished;
  });

  const reload = useCallback(async () => {
    const id = groupRef.current;
    const res = await Photo.listUnprocessed(id, 500);
    if (res.error || id !== groupRef.current) return; // failed or stale: the next poll retries
    const now = new Set(res.data.map((p) => p.id));
    const before = previous.current?.groupId === id ? previous.current.ids : null;
    previous.current = { groupId: id, ids: now };
    setState({ groupId: id, rows: res.data });
    if (before) {
      const finished = [...before].filter((photoId) => !now.has(photoId));
      if (finished.length) finishedRef.current(finished);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [groupId, reload]);

  const pending = useMemo(() => (rows ?? []).filter((p) => p.face_status === 'pending'), [rows]);
  const polling = pending.length > 0;
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reload();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [polling, reload]);

  return { pending, failed: (rows ?? []).filter((p) => p.face_status === 'failed'), loaded: rows !== null, reload };
}
