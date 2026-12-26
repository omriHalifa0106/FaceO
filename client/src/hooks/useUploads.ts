// src/hooks/useUploads.ts — a view of the upload queue (lib/uploadQueue.ts),
// for one group or for the whole app.
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { getUploads, isPending, subscribeUploads, type UploadItem } from '@/lib/uploadQueue';
import type { UUID } from '@/types';

export interface UploadsView {
  items: UploadItem[];
  /** Something is waiting or uploading. */
  running: boolean;
  total: number;
  /** In the event: uploaded now, or already there. */
  done: number;
  skipped: number;
  failed: number;
  /** Failed ones another try can help. */
  retryable: number;
  /** Must be picked again from the device. */
  needFile: number;
  /** 0..100 by bytes, so big photos count more. */
  percent: number;
  /** null while unknown. */
  secondsLeft: number | null;
  offline: boolean;
  /** Everything left is stored on this device: closing the page is fine. */
  safeToClose: boolean;
}

export function useUploads(groupId?: UUID): UploadsView {
  const snap = useSyncExternalStore(subscribeUploads, getUploads);
  return useMemo(() => {
    const items = snap.items.filter((i) => !groupId || i.groupId === groupId);
    const pending = items.filter(isPending);
    const failed = items.filter((i) => i.stage === 'error');
    const counted = items.filter((i) => i.stage !== 'error');
    const size = counted.reduce((sum, i) => sum + i.size, 0);
    const sent = counted.reduce((sum, i) => sum + i.sent, 0);
    return {
      items,
      running: pending.length > 0 || items.some((i) => snap.activeIds.has(i.id)),
      total: items.length,
      done: items.filter((i) => i.stage === 'done').length,
      skipped: items.filter((i) => i.skipped).length,
      failed: failed.length,
      retryable: failed.filter((i) => !i.permanent && !i.needsFile).length,
      needFile: failed.filter((i) => i.needsFile).length,
      percent: size ? Math.min(100, Math.floor((sent / size) * 100)) : 0,
      secondsLeft: snap.bytesPerSecond && !snap.offline ? (size - sent) / snap.bytesPerSecond : null,
      offline: snap.offline,
      safeToClose: pending.every((i) => i.stored || i.drive || i.key),
    };
  }, [snap, groupId]);
}

/** Runs `onFinished` when a group's upload goes from running to finished. */
export function useUploadFinished(view: UploadsView, onFinished: (view: UploadsView) => void) {
  const was = useRef(false);
  const latest = useRef(onFinished);
  useEffect(() => {
    latest.current = onFinished;
  });
  useEffect(() => {
    // Also after a cancel; callers look at the counts.
    if (was.current && !view.running) latest.current(view);
    was.current = view.running;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it starts or stops
  }, [view.running]);
}
