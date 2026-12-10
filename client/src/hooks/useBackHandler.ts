// src/hooks/useBackHandler.ts — close an overlay with Android's back button.
import { useEffect, useRef } from 'react';
import { pushBackHandler } from '@/lib/native';

/** While `active`, the back button calls `onBack` instead of leaving the page. */
export function useBackHandler(active: boolean, onBack: () => void) {
  const ref = useRef(onBack);
  useEffect(() => {
    ref.current = onBack;
  });
  useEffect(() => {
    if (!active) return;
    return pushBackHandler(() => ref.current());
  }, [active]);
}
