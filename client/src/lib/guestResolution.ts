// src/lib/guestResolution.ts — move my guest faces over to me.
//
// Faces are found and matched on the server (see lib/faceRecognition.ts).
// When someone joins a group or wants to look again, resolve_my_guest_tags()
// moves faces that match their face profile from "Guest N" to them.

import { supabase } from '@/lib/supabaseClient';
import { attempt, type Result } from '@/lib/result';
import type { UUID } from '@/types';

/**
 * Re-attribute guest faces that match the current user's face profile.
 * Pass a groupId to limit it to one group. Returns the number of faces linked.
 */
export function resolveMyGuestTags(groupId?: UUID): Promise<Result<number>> {
  return attempt(async () => {
    const { data, error } = await supabase.rpc('resolve_my_guest_tags', { p_group_id: groupId ?? null });
    if (error) throw error;
    return Number(data ?? 0);
  }, 'Could not look for your photos');
}
