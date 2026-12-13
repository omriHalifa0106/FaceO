-- =============================================================================
-- FaceO — where an imported photo came from (Google Drive link import)
--
-- photos.source_ref names the original file of an imported photo, e.g.
-- 'drive:<fileId>'. Uploads from the device leave it NULL.
--
-- One source file maps to at most one photo per group, so importing the same
-- Drive link twice (or two members importing it at once) cannot create
-- duplicates: the second insert fails on the unique index and the client
-- treats it as "already imported". Before importing, the client asks which
-- refs the group already has with a plain SELECT (photos_select RLS: members).
--
-- The value is set once, on insert (photos_insert policy already limits who
-- can insert). Column-level UPDATE grants on photos stay taken_at only, so it
-- cannot be changed afterwards by clients.
-- =============================================================================

alter table public.photos
  add column if not exists source_ref text;

-- Format check: a known source prefix + an opaque id (Drive ids are
-- [A-Za-z0-9_-]). Keeps arbitrary text (or huge strings) out of the column.
alter table public.photos drop constraint if exists photos_source_ref_format;
alter table public.photos
  add constraint photos_source_ref_format
  check (source_ref is null or source_ref ~ '^drive:[A-Za-z0-9_-]{10,200}$');

create unique index if not exists photos_group_source_ref_key
  on public.photos (group_id, source_ref)
  where source_ref is not null;

comment on column public.photos.source_ref is
  'Original file of an imported photo, e.g. drive:<fileId>; NULL for device uploads. Unique per group.';
