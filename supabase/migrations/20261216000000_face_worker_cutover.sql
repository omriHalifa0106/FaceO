-- =============================================================================
-- FaceO — server-side face worker, part B (cutover)
--
-- Apply ONLY after re-embedding is finished (worker CLI: reembed, then
-- reembed-users, then reembed-finish). From here on:
--
--   * every matching function reads the v2 vectors (512-d, cosine distance):
--     resolve_my_guest_tags, list_my_possible_matches, dismiss_possible_match,
--     reject_my_tag, assign_tag, merge_guest
--   * the browser no longer detects faces. Old app versions keep working
--     without writing anything: ingest_photo_faces and mark_photo_face_failed
--     become no-ops, and saving a browser (128-d) face profile is refused with
--     an "update the app" message
--   * worker_set_face_reference also links the member's guest faces and
--     returns how many photos it linked
--   * new photos wake the worker (pg_net -> POST {worker}/process), and a
--     pg_cron sweep every 5 minutes calls it ONLY when photos are waiting
--   * request_face_scan: members retry a failed photo
--   * my_face_profile_status: none / outdated (must re-enroll) / ready
--
-- Worker address and secret live in Supabase Vault, never in a migration:
--   select vault.create_secret('https://<modal-web-url>', 'faceo_worker_url');
--   select vault.create_secret('<WORKER_WEBHOOK_SECRET>', 'faceo_worker_secret');
-- Without them the wake-up calls are skipped (nothing fails).
--
-- The 128-d columns stay (read by nothing new) until a later clean-up.
-- =============================================================================

do $$ begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_net not available (%): the worker will not be woken by the database', sqlerrm;
end $$;

do $$ begin
  create extension if not exists pg_cron;
exception when others then
  raise notice 'pg_cron not available (%): no stuck-photo sweep', sqlerrm;
end $$;

-- -----------------------------------------------------------------------------
-- References (v2)
-- -----------------------------------------------------------------------------
-- A member's v2 references: enrolled profile + faces they confirmed as
-- themselves while consenting (same rules as member_face_references_v2).
create or replace function public.face_references_v2(p_user_id uuid)
returns table (embedding extensions.vector(512))
language sql stable security definer set search_path = public, extensions as $$
  select ufe.embedding_v2 from public.user_face_embeddings ufe
   where ufe.user_id = p_user_id and ufe.embedding_v2 is not null
  union all
  select te.embedding_v2
    from public.tags t
    join public.tag_embeddings te on te.tag_id = t.id
    join public.users u           on u.id = t.user_id and u.face_consent_at is not null
   where t.user_id = p_user_id
     and t.source = 'manual'
     and t.assigned_by = p_user_id
     and te.embedding_v2 is not null
$$;

-- Re-attribute unassigned / guest faces in p_user_id's groups that match one
-- of their references. At most one face per photo, never in a photo they are
-- already in, hid from, or said "not me" to.
create or replace function public.resolve_guest_tags_v2(p_user_id uuid, p_group_id uuid default null)
returns integer language plpgsql security definer set search_path = public, extensions as $$
declare v_count integer;
begin
  if p_user_id is null or not exists (select 1 from public.face_references_v2(p_user_id)) then
    return 0;
  end if;

  with refs as materialized (
    select embedding from public.face_references_v2(p_user_id)
  ),
  candidates as (
    select t.id, t.photo_id, t.guest_id, d.dist,
           row_number() over (partition by t.photo_id order by d.dist) as rn
      from public.tags t
      join public.tag_embeddings te on te.tag_id = t.id
      join public.group_members gm  on gm.group_id = t.group_id and gm.user_id = p_user_id
      cross join lateral (select min(te.embedding_v2 <=> r.embedding) as dist from refs r) d
     where t.user_id is null
       and te.embedding_v2 is not null
       and not exists (select 1 from public.photo_hide_requests h where h.photo_id = t.photo_id and h.user_id = p_user_id)
       and not public.is_face_rejected_v2(t.photo_id, p_user_id, te.embedding_v2)
       and (p_group_id is null or t.group_id = p_group_id)
       and d.dist < public.face_match_threshold_v2()
  ),
  chosen as (
    select c.* from candidates c
     where c.rn = 1
       and not exists (select 1 from public.tags x where x.photo_id = c.photo_id and x.user_id = p_user_id)
  ),
  upd as (
    update public.tags t
       set user_id = p_user_id, guest_id = null, match_distance = c.dist, source = 'auto'
      from chosen c
     where t.id = c.id
    returning c.guest_id
  )
  select count(*) into v_count from upd;

  delete from public.event_guests eg
   where eg.group_id in (select group_id from public.group_members where user_id = p_user_id)
     and (p_group_id is null or eg.group_id = p_group_id)
     and not exists (select 1 from public.tags t where t.guest_id = eg.id);

  return v_count;
end $$;

-- Same name and signature as before: join_group_by_token, assign_tag and
-- merge_guest call it, and so do current clients.
create or replace function public.resolve_my_guest_tags(p_group_id uuid default null)
returns integer language plpgsql security definer set search_path = public, extensions as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  return public.resolve_guest_tags_v2(auth.uid(), p_group_id);
end $$;

-- -----------------------------------------------------------------------------
-- "Not me" (v2)
-- -----------------------------------------------------------------------------
-- Store that p_user_id is not the face of p_tag_id (if not stored already).
-- The box is kept so the rejection survives a future re-embedding.
create or replace function public.record_face_rejection(p_tag_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare v_tag public.tags%rowtype; v_emb vector(128); v_emb2 vector(512);
begin
  select * into v_tag from public.tags where id = p_tag_id;
  if v_tag.id is null then return; end if;
  select te.embedding, te.embedding_v2 into v_emb, v_emb2 from public.tag_embeddings te where te.tag_id = p_tag_id;

  if v_emb2 is not null then
    if public.is_face_rejected_v2(v_tag.photo_id, p_user_id, v_emb2) then return; end if;
  elsif v_emb is not null then
    -- a face the re-embedding could not convert: keep the old vector
    if public.is_face_rejected(v_tag.photo_id, p_user_id, v_emb) then return; end if;
  else
    return;
  end if;

  insert into public.face_rejections (photo_id, group_id, user_id, embedding, embedding_v2, box)
  values (v_tag.photo_id, v_tag.group_id, p_user_id, v_emb, v_emb2, v_tag.box);
end $$;

create or replace function public.reject_my_tag(p_tag_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare v_tag public.tags%rowtype;
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;

  select * into v_tag from public.tags where id = p_tag_id;
  if v_tag.id is null or v_tag.user_id is distinct from auth.uid() then
    raise exception 'Tag not found' using errcode = 'P0002';
  end if;

  perform public.record_face_rejection(p_tag_id, auth.uid());

  -- Release the face: it stays in the photo as "unknown" and can still be
  -- matched to whoever it really is. user_marked is kept (a hand-marked face
  -- stays a face).
  update public.tags
     set user_id = null, guest_id = null, source = 'auto',
         match_distance = null, assigned_by = auth.uid()
   where id = p_tag_id;
end $$;

create or replace function public.dismiss_possible_match(p_tag_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare v_tag public.tags%rowtype;
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;

  select * into v_tag from public.tags where id = p_tag_id;
  if v_tag.id is null or not public.is_group_member(v_tag.group_id) then
    raise exception 'Tag not found' using errcode = 'P0002';
  end if;

  perform public.record_face_rejection(p_tag_id, auth.uid());
end $$;

-- -----------------------------------------------------------------------------
-- "Maybe you?" (v2)
-- -----------------------------------------------------------------------------
-- Cosine distances: automatic match below face_match_threshold_v2() (0.6);
-- suggestions up to 0.7 (stage-0 bench: different people >= 0.75).
create or replace function public.max_possible_match_distance_v2()
returns real language sql immutable as $$ select 0.7::real $$;

-- Same signature as before. p_max_distance is a cosine distance now; a value
-- under the automatic threshold (old app versions sent L2 values around 0.6)
-- is raised so the list isn't empty.
create or replace function public.list_my_possible_matches(
  p_group_id     uuid default null,
  p_max_distance real default null,
  p_limit        int  default 60,
  p_offset       int  default 0)
returns table (
  tag_id      uuid,
  photo_id    uuid,
  group_id    uuid,
  box         jsonb,
  distance    real,
  storage_key text,
  thumb_key   text)
language plpgsql stable security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_uid       uuid := auth.uid();
  v_threshold real := public.face_match_threshold_v2();
  v_max       real := public.max_possible_match_distance_v2();
begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if p_group_id is not null and not public.is_group_member(p_group_id) then
    raise exception 'Group not found' using errcode = 'P0002';
  end if;
  if p_max_distance is not null and p_max_distance > v_threshold then
    v_max := least(p_max_distance, v_max);
  end if;

  return query
  with refs as materialized (
    select r.embedding from public.face_references_v2(v_uid) r
  ),
  candidates as (
    select t.id as tag_id, t.photo_id, t.group_id, t.box, d.dist,
           row_number() over (partition by t.photo_id order by d.dist) as rn
      from public.tags t
      join public.tag_embeddings te on te.tag_id = t.id
      join public.group_members gm  on gm.group_id = t.group_id and gm.user_id = v_uid
      cross join lateral (select min(te.embedding_v2 <=> r.embedding) as dist from refs r) d
     where t.user_id is null
       and te.embedding_v2 is not null
       and (p_group_id is null or t.group_id = p_group_id)
       and d.dist >= v_threshold
       and d.dist <  v_max
       and not exists (select 1 from public.tags x
                        where x.photo_id = t.photo_id and x.user_id = v_uid)
       and not exists (select 1 from public.photo_hide_requests h
                        where h.photo_id = t.photo_id and h.user_id = v_uid)
       and not public.is_face_rejected_v2(t.photo_id, v_uid, te.embedding_v2)
  )
  select c.tag_id, c.photo_id, c.group_id, c.box, round(c.dist::numeric, 3)::real,
         p.storage_key, p.thumb_key
    from candidates c
    join public.photos p on p.id = c.photo_id
   where c.rn = 1
   order by c.dist, p.created_at desc
   limit least(greatest(coalesce(p_limit, 60), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
end $$;

-- -----------------------------------------------------------------------------
-- Tag management (v2 rejection checks; otherwise as in 20261210000000_not_me)
-- -----------------------------------------------------------------------------
create or replace function public.merge_guest(p_guest_id uuid, p_user_id uuid default null, p_into_guest_id uuid default null)
returns integer language plpgsql security definer set search_path = public, extensions as $$
declare v_group_id uuid; v_count int;
begin
  if (p_user_id is null) = (p_into_guest_id is null) then
    raise exception 'Provide exactly one merge target' using errcode = '22023';
  end if;

  select group_id into v_group_id from public.event_guests where id = p_guest_id;
  if v_group_id is null or not public.is_group_member(v_group_id) then
    raise exception 'Guest not found' using errcode = 'P0002';
  end if;

  if p_user_id is not null then
    if not exists (select 1 from public.group_members where group_id = v_group_id and user_id = p_user_id) then
      raise exception 'That user is not a member of this group' using errcode = '22023';
    end if;
    -- photos already containing the user (or hidden / rejected) keep the face unassigned
    update public.tags t set guest_id = null, source = 'manual', assigned_by = auth.uid()
     where t.guest_id = p_guest_id
       and (exists (select 1 from public.tags x where x.photo_id = t.photo_id and x.user_id = p_user_id)
            or exists (select 1 from public.photo_hide_requests h where h.photo_id = t.photo_id and h.user_id = p_user_id)
            or exists (select 1 from public.tag_embeddings te
                        where te.tag_id = t.id and te.embedding_v2 is not null
                          and public.is_face_rejected_v2(t.photo_id, p_user_id, te.embedding_v2)));
    update public.tags set user_id = p_user_id, guest_id = null, source = 'manual',
                           match_distance = null, assigned_by = auth.uid()
     where guest_id = p_guest_id;
  else
    if p_into_guest_id = p_guest_id
       or not exists (select 1 from public.event_guests where id = p_into_guest_id and group_id = v_group_id) then
      raise exception 'Invalid target guest' using errcode = '22023';
    end if;
    update public.tags set guest_id = p_into_guest_id, source = 'manual', assigned_by = auth.uid()
     where guest_id = p_guest_id;
  end if;
  get diagnostics v_count = row_count;

  delete from public.event_guests where id = p_guest_id;

  if p_user_id = auth.uid() then
    perform public.resolve_my_guest_tags(v_group_id);
  end if;
  return v_count;
end $$;

create or replace function public.assign_tag(p_tag_id uuid, p_user_id uuid default null, p_guest_id uuid default null)
returns integer language plpgsql security definer set search_path = public, extensions as $$
declare v_tag public.tags%rowtype; v_emb vector(512);
begin
  if p_user_id is not null and p_guest_id is not null then
    raise exception 'Choose a member or a guest, not both' using errcode = '22023';
  end if;

  select * into v_tag from public.tags where id = p_tag_id;
  if v_tag.id is null or not public.is_group_member(v_tag.group_id) then
    raise exception 'Tag not found' using errcode = 'P0002';
  end if;

  if p_user_id is not null then
    if not exists (select 1 from public.group_members where group_id = v_tag.group_id and user_id = p_user_id) then
      raise exception 'That user is not a member of this group' using errcode = '22023';
    end if;
    if exists (select 1 from public.photo_hide_requests h where h.photo_id = v_tag.photo_id and h.user_id = p_user_id) then
      raise exception 'This person asked not to be tagged in this photo' using errcode = '42501';
    end if;
    select te.embedding_v2 into v_emb from public.tag_embeddings te where te.tag_id = p_tag_id;
    if v_emb is not null and public.is_face_rejected_v2(v_tag.photo_id, p_user_id, v_emb) then
      if p_user_id = auth.uid() then
        -- changed my mind: tagging myself overrides my own earlier "not me"
        delete from public.face_rejections fr
         where fr.photo_id = v_tag.photo_id and fr.user_id = p_user_id
           and fr.embedding_v2 is not null
           and fr.embedding_v2 <=> v_emb < public.same_face_threshold_v2();
      else
        raise exception 'This person said this face is not them' using errcode = '42501';
      end if;
    end if;
    if exists (select 1 from public.tags where photo_id = v_tag.photo_id and user_id = p_user_id and id <> p_tag_id) then
      raise exception 'That person is already tagged in this photo' using errcode = '23505';
    end if;
  end if;

  if p_guest_id is not null
     and not exists (select 1 from public.event_guests where id = p_guest_id and group_id = v_tag.group_id) then
    raise exception 'Guest not found in this group' using errcode = '22023';
  end if;

  update public.tags
     set user_id = p_user_id, guest_id = p_guest_id, source = 'manual',
         match_distance = null, assigned_by = auth.uid()
   where id = p_tag_id;

  delete from public.event_guests eg
   where eg.id = v_tag.guest_id
     and not exists (select 1 from public.tags t where t.guest_id = eg.id);

  if p_user_id is not null and p_user_id = auth.uid() then
    return public.resolve_my_guest_tags(v_tag.group_id);
  end if;
  return 0;
end $$;

-- -----------------------------------------------------------------------------
-- Old app versions: detection results are ignored, nothing breaks
-- -----------------------------------------------------------------------------
-- The worker finds the faces now. Browser results (128-d) are dropped; the
-- photo keeps its queue status and the caller gets the photo's current tags.
create or replace function public.ingest_photo_faces(p_photo_id uuid, p_faces jsonb)
returns table (tag_id uuid, user_id uuid, guest_id uuid, box jsonb, match_distance real)
language plpgsql security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare v_group_id uuid;
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select p.group_id into v_group_id from public.photos p where p.id = p_photo_id;
  if v_group_id is null or not public.is_group_member(v_group_id) then
    raise exception 'Photo not found' using errcode = 'P0002';
  end if;

  return query
    select t.id, t.user_id, t.guest_id, t.box, t.match_distance
      from public.tags t where t.photo_id = p_photo_id
     order by t.created_at;
end $$;

-- The worker owns face_status now; a browser failure says nothing about it.
create or replace function public.mark_photo_face_failed(p_photo_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_group_id uuid;
begin
  select group_id into v_group_id from public.photos where id = p_photo_id;
  if v_group_id is null or not public.is_group_member(v_group_id) then
    raise exception 'Photo not found' using errcode = 'P0002';
  end if;
end $$;

-- Face profiles are written by the worker only (POST /enroll ->
-- worker_set_face_reference). A direct write from the app (old versions
-- upload a 128-d vector) gets a clear message instead of a silent no-match.
-- Deliberately NOT security definer: current_user is the API role of the caller.
create or replace function public.user_face_embeddings_client_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then
    raise exception 'This version of FaceO is out of date. Please update the app to save your face profile.'
      using errcode = '0A000';
  end if;
  return new;
end $$;

drop trigger if exists user_face_embeddings_client_guard on public.user_face_embeddings;
create trigger user_face_embeddings_client_guard
  before insert or update on public.user_face_embeddings
  for each row execute function public.user_face_embeddings_client_guard();

-- Defence in depth: no client write path at all (delete stays: the owner may
-- remove their own profile).
drop policy if exists ufe_insert on public.user_face_embeddings;
drop policy if exists ufe_update on public.user_face_embeddings;

-- -----------------------------------------------------------------------------
-- Enrollment: store the profile and link the member's faces in one call
-- -----------------------------------------------------------------------------
drop function if exists public.worker_set_face_reference(uuid, jsonb, int);
create function public.worker_set_face_reference(p_user_id uuid, p_embedding jsonb, p_sample_count int)
returns integer language plpgsql security definer set search_path = public, extensions as $$
declare v_emb vector(512);
begin
  if jsonb_typeof(p_embedding) <> 'array' or jsonb_array_length(p_embedding) <> 512 then
    raise exception 'The face profile needs a 512-number embedding' using errcode = '22023';
  end if;
  v_emb := (p_embedding #>> '{}')::vector(512);
  insert into public.user_face_embeddings (user_id, embedding, embedding_v2, model, sample_count)
  values (p_user_id, null, v_emb, public.face_worker_model(), greatest(coalesce(p_sample_count, 1), 1))
  on conflict (user_id) do update
     set embedding = null,
         embedding_v2 = excluded.embedding_v2,
         model = excluded.model,
         sample_count = excluded.sample_count,
         updated_at = now();
  return public.resolve_guest_tags_v2(p_user_id, null);
end $$;

-- users.face_enrolled_at means "can be recognised": only a v2 profile counts.
-- Members whose old profile could not be converted then see the app's usual
-- "add a selfie" prompts. The row itself stays until they enroll again.
create or replace function public.sync_face_enrolled()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    update public.users set face_enrolled_at = null where id = old.user_id;
    return old;
  end if;
  update public.users
     set face_enrolled_at = case when new.embedding_v2 is not null then now() end
   where id = new.user_id;
  return new;
end $$;

update public.users u
   set face_enrolled_at = null
 where u.face_enrolled_at is not null
   and not exists (select 1 from public.user_face_embeddings ufe
                    where ufe.user_id = u.id and ufe.embedding_v2 is not null);

-- 'none': no profile; 'outdated': made by the old model, enroll again; 'ready'.
create or replace function public.my_face_profile_status()
returns text language sql stable security definer set search_path = public as $$
  select case
           when ufe.user_id is null then 'none'
           when ufe.embedding_v2 is null then 'outdated'
           else 'ready'
         end
    from (select auth.uid() as uid) me
    left join public.user_face_embeddings ufe on ufe.user_id = me.uid
$$;

-- -----------------------------------------------------------------------------
-- Waking the worker
-- -----------------------------------------------------------------------------
-- Fire-and-forget POST {faceo_worker_url}/process. pg_net sends it after the
-- transaction commits, so an upload never waits for (or fails because of)
-- the worker. Returns whether a request was queued.
create or replace function public.face_worker_kick(p_reason text)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare v_url text; v_secret text;
begin
  begin
    select ds.decrypted_secret into v_url    from vault.decrypted_secrets ds where ds.name = 'faceo_worker_url';
    select ds.decrypted_secret into v_secret from vault.decrypted_secrets ds where ds.name = 'faceo_worker_secret';
  exception when others then
    return false;  -- no Vault (local database): nothing to call
  end;
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    return false;
  end if;

  perform net.http_post(
    url := rtrim(v_url, '/') || '/process',
    body := jsonb_build_object('reason', left(coalesce(p_reason, ''), 40)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Worker-Secret', v_secret),
    timeout_milliseconds := 5000);
  return true;
exception when others then
  raise warning 'face worker wake-up failed: %', sqlerrm;
  return false;
end $$;

-- One call per INSERT statement (a batch upload wakes the worker once; the
-- worker also ignores calls within 10 s of the previous one).
create or replace function public.photos_wake_face_worker()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from new_photos where face_status <> 'done') then
    perform public.face_worker_kick('upload');
  end if;
  return null;
end $$;

drop trigger if exists photos_wake_face_worker on public.photos;
create trigger photos_wake_face_worker
  after insert on public.photos
  referencing new table as new_photos
  for each statement execute function public.photos_wake_face_worker();

-- Every 5 minutes (pg_cron): give up on photos whose last attempt died, and
-- wake the worker only if photos have been waiting for over a minute (an
-- upload wakes it right away; this catches missed or failed wake-ups).
create or replace function public.face_worker_sweep()
returns integer language plpgsql security definer set search_path = public as $$
declare v_waiting int;
begin
  update public.photos
     set face_status = 'failed', face_locked_until = null, processed_at = now(),
         face_error = coalesce(face_error, 'Stopped after repeated attempts')
   where face_status = 'pending'
     and face_attempts >= public.face_worker_max_attempts()
     and (face_locked_until is null or face_locked_until < now());

  select count(*) into v_waiting
    from public.photos p
   where p.face_status <> 'done'
     and p.face_attempts < public.face_worker_max_attempts()
     and (p.face_locked_until is null or p.face_locked_until < now())
     and p.created_at < now() - interval '1 minute';

  if v_waiting > 0 then
    perform public.face_worker_kick('sweep');
  end if;
  return v_waiting;
end $$;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    -- same job name = update, so re-running the migration is safe
    perform cron.schedule('faceo-face-worker-sweep', '*/5 * * * *', 'select public.face_worker_sweep()');
  end if;
end $$;

-- A member asks to scan a photo again ("Try again" on a failed photo).
-- Returns the photo's face_status afterwards.
create or replace function public.request_face_scan(p_photo_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare v_photo public.photos%rowtype;
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select * into v_photo from public.photos where id = p_photo_id;
  if v_photo.id is null or not public.is_group_member(v_photo.group_id) then
    raise exception 'Photo not found' using errcode = 'P0002';
  end if;

  if v_photo.face_status = 'failed'
     or (v_photo.face_status = 'pending'
         and v_photo.face_attempts >= public.face_worker_max_attempts()
         and (v_photo.face_locked_until is null or v_photo.face_locked_until < now())) then
    update public.photos
       set face_status = 'pending', face_attempts = 0, face_error = null, face_locked_until = null
     where id = p_photo_id;
    perform public.face_worker_kick('retry');
    return 'pending';
  end if;
  return v_photo.face_status;
end $$;

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke execute on function public.face_references_v2(uuid)                     from public, anon, authenticated;
revoke execute on function public.resolve_guest_tags_v2(uuid, uuid)            from public, anon, authenticated;
revoke execute on function public.record_face_rejection(uuid, uuid)            from public, anon, authenticated;
revoke execute on function public.face_worker_kick(text)                       from public, anon, authenticated;
revoke execute on function public.photos_wake_face_worker()                    from public, anon, authenticated;
revoke execute on function public.face_worker_sweep()                          from public, anon, authenticated;
revoke execute on function public.worker_set_face_reference(uuid, jsonb, int)  from public, anon, authenticated;
grant  execute on function public.worker_set_face_reference(uuid, jsonb, int)  to service_role;

revoke execute on function public.max_possible_match_distance_v2()             from public, anon;
grant  execute on function public.max_possible_match_distance_v2()             to authenticated;
revoke execute on function public.my_face_profile_status()                     from public, anon;
grant  execute on function public.my_face_profile_status()                     to authenticated;
revoke execute on function public.request_face_scan(uuid)                      from public, anon;
grant  execute on function public.request_face_scan(uuid)                      to authenticated;

-- unchanged signatures keep their grants; restated for clarity
revoke execute on function public.list_my_possible_matches(uuid, real, int, int) from public, anon;
grant  execute on function public.list_my_possible_matches(uuid, real, int, int) to authenticated;
revoke execute on function public.dismiss_possible_match(uuid)                   from public, anon;
grant  execute on function public.dismiss_possible_match(uuid)                   to authenticated;
revoke execute on function public.reject_my_tag(uuid)                            from public, anon;
grant  execute on function public.reject_my_tag(uuid)                            to authenticated;
revoke execute on function public.assign_tag(uuid, uuid, uuid)                   from public, anon;
grant  execute on function public.assign_tag(uuid, uuid, uuid)                   to authenticated;
grant  execute on function public.resolve_my_guest_tags(uuid)                    to authenticated;
