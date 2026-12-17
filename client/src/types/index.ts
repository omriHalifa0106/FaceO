// src/types/index.ts — row shapes returned by the data layer (mirror the SQL schema)

export type UUID = string;

/** public.users — never contains biometric data. */
export interface Profile {
  id: UUID;
  full_name: string;
  phone: string | null;
  avatar_key: string | null;
  face_enrolled_at: string | null;
  /** When the user agreed to biometric processing (required to enroll). */
  face_consent_at: string | null;
  face_consent_version: string | null;
  /** Joined from an invite without an account (anonymous sign-in). Set by the database. */
  is_guest: boolean;
  created_at: string;
  updated_at: string;
}

export type ProfileUpdate = Partial<Pick<Profile, 'full_name' | 'phone' | 'avatar_key'>>;

export type GroupKind = 'event' | 'group';
export type MemberRole = 'owner' | 'admin' | 'member';

export interface Group {
  id: UUID;
  name: string;
  description: string | null;
  kind: GroupKind;
  event_date: string | null;
  location: string | null;
  invite_token: string;
  created_by: UUID | null;
  created_at: string;
  updated_at: string;
}

export interface GroupSummary extends Group {
  member_count: number;
  photo_count: number;
  my_role: MemberRole;
  /** Storage keys (thumbnail when available) of the newest photos, for the card cover. */
  cover_keys: string[];
}

export interface GroupInput {
  name: string;
  description?: string | null;
  kind?: GroupKind;
  event_date?: string | null;
  location?: string | null;
}

export interface GroupMember {
  group_id: UUID;
  user_id: UUID;
  role: MemberRole;
  joined_at: string;
  user: Pick<Profile, 'id' | 'full_name' | 'avatar_key' | 'face_enrolled_at' | 'is_guest'> | null;
}

export interface InvitePreview {
  group_id: UUID;
  name: string;
  kind: GroupKind;
  event_date: string | null;
  member_count: number;
  is_member: boolean;
}

export type FaceStatus = 'pending' | 'done' | 'failed';

export interface Photo {
  id: UUID;
  group_id: UUID;
  uploaded_by: UUID | null;
  storage_key: string;
  /** Small JPEG for grids (null until generated). */
  thumb_key: string | null;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  taken_at: string | null;
  face_status: FaceStatus;
  face_count: number;
  has_faces: boolean;
  processed_at: string | null;
  /** Original file of an imported photo, e.g. 'drive:<fileId>'; null for device uploads. */
  source_ref?: string | null;
  /** 0..1, mostly sharpness (face worker); null for photos processed before it existed. */
  quality?: number | null;
  /** Set when a near-identical, better shot of the same moment exists: its id. */
  dup_of?: UUID | null;
  created_at: string;
}

export interface PhotoInsert {
  group_id: UUID;
  storage_key: string;
  mime_type: string;
  size_bytes: number;
  width?: number | null;
  height?: number | null;
  source_ref?: string | null;
  taken_at?: string | null;
}

/** all = everything, mine = I appear, with_others = I appear with someone else, no_faces = scenery */
export type PhotoFilter = 'all' | 'mine' | 'with_others' | 'no_faces' | 'removal_requests';

/** "Hide me": a person asked not to appear in a photo. */
export interface PhotoHideRequest {
  photo_id: UUID;
  group_id: UUID;
  user_id: UUID;
  created_at: string;
  user: { id: UUID; full_name: string } | null;
}

/** Normalised face box, all values 0..1 relative to the image. */
/** A group's plan, its effective limits (null = unlimited) and current usage. */
export interface PlanUsage {
  plan_id: string;
  plan_name: string;
  max_photos: number | null;
  max_members: number | null;
  retention_days: number | null;
  /** When a one-off pass ends (then free limits apply); null = no end. */
  plan_expires_at: string | null;
  photo_count: number;
  member_count: number;
  /** Photos are kept until this date (YYYY-MM-DD); null = forever. */
  storage_until: string | null;
}

/** What's new in one of my groups since I last opened it (in-app notifications). */
export interface GroupActivity {
  group_id: UUID;
  group_name: string;
  /** Others' uploads since I last opened the group. */
  new_photos: number;
  /** Photos I was newly recognised in since then. */
  new_photos_of_me: number;
  latest_at: string | null;
}

/** A face that is close to the user's references, but not close enough to be tagged automatically. */
export interface PossibleMatch {
  tag_id: UUID;
  photo_id: UUID;
  group_id: UUID;
  box: FaceBox;
  /** Cosine distance to the user's closest reference (0.6 = auto-tag threshold). */
  distance: number;
  storage_key: string;
  thumb_key: string | null;
}

export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EventGuest {
  id: UUID;
  group_id: UUID;
  guest_number: number;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface Tag {
  id: UUID;
  photo_id: UUID;
  group_id: UUID;
  user_id: UUID | null;
  guest_id: UUID | null;
  box: FaceBox;
  det_score: number | null;
  match_distance: number | null;
  source: 'auto' | 'manual';
  created_at: string;
}

export interface TagWithPerson extends Tag {
  user: Pick<Profile, 'id' | 'full_name' | 'avatar_key' | 'is_guest'> | null;
  guest: Pick<EventGuest, 'id' | 'guest_number' | 'display_name'> | null;
}

/** One "folder" in a group's People view (from get_group_people). */
export interface GroupPerson {
  kind: 'member' | 'guest';
  user_id: UUID | null;
  guest_id: UUID | null;
  name: string;
  avatar_key: string | null;
  photo_count: number;
  sample_storage_key: string | null;
  sample_thumb_key: string | null;
  sample_box: FaceBox | null;
  /** Member who joined as a guest without an account. */
  is_guest: boolean;
}

export type PersonRef = { userId: UUID } | { guestId: UUID };
