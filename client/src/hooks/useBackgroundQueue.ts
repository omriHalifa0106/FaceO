// src/hooks/useBackgroundQueue.ts — React view of lib/backgroundProcessing.ts
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getQueueSnapshot, subscribeQueueEvents, subscribeQueueState, type GroupQueueState, type QueueEvent } from '@/lib/backgroundProcessing';
import type { UUID } from '@/types';

/** Background progress for one group, or null when nothing is queued for it. */
export function useGroupQueue(groupId: UUID): GroupQueueState | null {
  const snap = useSyncExternalStore(subscribeQueueState, getQueueSnapshot);
  return snap.get(groupId) ?? null;
}

/** Listen to queue events for one group (latest handler is always used). */
export function useQueueEvents(groupId: UUID, handler: (e: QueueEvent) => void) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(
    () =>
      subscribeQueueEvents((e) => {
        if (e.groupId === groupId) ref.current(e);
      }),
    [groupId],
  );
}
