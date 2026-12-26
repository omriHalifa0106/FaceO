// src/components/UploadWatcher.tsx — tells a gallery when a group's upload added
// photos. Draws nothing; separate so that upload progress (several updates a
// second) doesn't re-render the whole grid.
import { useEffect, useRef } from 'react';
import { useUploadFinished, useUploads } from '@/hooks/useUploads';
import type { UUID } from '@/types';

/** How often new photos are pulled in while an upload runs. */
const LIVE_REFRESH_MS = 5000;

export default function UploadWatcher({ groupId, onProgress, onFinished }: { groupId: UUID; onProgress: () => void; onFinished: () => void }) {
  const uploads = useUploads(groupId);
  useUploadFinished(uploads, onFinished);
  const done = uploads.running ? uploads.done : 0;
  const shownAt = useRef(0);
  const latest = useRef(onProgress);
  useEffect(() => {
    latest.current = onProgress;
  });
  useEffect(() => {
    if (!done || Date.now() - shownAt.current < LIVE_REFRESH_MS) return;
    shownAt.current = Date.now();
    latest.current();
  }, [done]);
  return null;
}
