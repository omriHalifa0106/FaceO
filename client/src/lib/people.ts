// src/lib/people.ts — how a member's name is shown.
import type { Dict } from '@/i18n/en';

/**
 * A member's display name. Guests (joined from an invite without an account)
 * may have left the name empty: show "Guest (no account)" rather than "Member".
 */
export function memberName(user: { full_name: string; is_guest?: boolean } | null | undefined, t: Dict): string {
  return user?.full_name || (user?.is_guest ? t.common.guestUser : t.common.member);
}
