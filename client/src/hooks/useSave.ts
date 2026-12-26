// src/hooks/useSave.ts — the current "save to gallery" (see lib/savePhotos)
import { useSyncExternalStore } from 'react';
import { getSaveState, subscribeSave } from '@/lib/savePhotos';

export const useSave = () => useSyncExternalStore(subscribeSave, getSaveState);
