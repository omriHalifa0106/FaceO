// src/hooks/useActivity.ts — React view of lib/activity.ts
import { useSyncExternalStore } from 'react';
import { getActivity, subscribeActivity } from '@/lib/activity';

export function useActivity() {
  return useSyncExternalStore(subscribeActivity, getActivity);
}
