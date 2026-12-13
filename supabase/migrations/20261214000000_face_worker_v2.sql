-- =============================================================================
-- FaceO — server-side face worker, part A (additive: nothing calls this yet)
--
-- Face detection moves from the browser (face-api, 128-d, L2) to a worker on
-- Modal (YuNet + AuraFace, 512-d, L2-normalised, compared with cosine
-- distance). This migration only ADDS what the worker needs:
--
--   * embedding_v2 vector(512) next to every 128-d embedding
--   * photo job bookkeeping (attempts, lease, model, last error)
--   * tags.user_marked: faces a member boxed by hand (kept on re-processing)
--   * face_rejections.box, so "not me" survives re-embedding (new boxes,
--     new vectors) by position instead of by the old 128-d vector
--   * worker RPCs, callable by the service_role ONLY:
--       worker_claim_photos, worker_fail_photo, worker_ingest_photo_v2,
--       worker_add_manual_face, worker_set_face_reference
--
-- The app keeps working exactly as before: every existing function still
-- reads the 128-d columns. Part B (after re-embedding) switches them to v2,
-- adds the DB -> worker trigger and the pg_cron sweep.
--
-- Biometric trust: only the worker writes v2 embeddings. Users never send a
-- vector; the worker's endpoints verify the user's JWT and pass the user id
-- as p_actor.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Settings
-- -----------------------------------------------------------------------------
-- Cosine distance (1 - cos) under which two faces are the same person.
-- Stage-0 bench: same person <= 0.48, different people >= 0.75. Re-check on
-- confirmed tags before part B.
create or replace function public.face_match_threshold_v2()
returns real language sql immutable as $$ select 0.6::real $$;

-- Max cosine distance between two detections of the SAME face (re-scans,
-- rotations; bench max 0.084).
create or replace function public.same_face_threshold_v2()
returns real language sql immutable as $$ select 0.25::real $$;

create or replace function public.face_worker_model()
returns text language sql immutable as $$ select 'auraface-v1/yunet-2023mar'::text $$;

create or replace function public.face_worker_max_attempts()
returns int language sql immutable as $$ select 3 $$;

-- -----------------------------------------------------------------------------
-- Columns
-- -----------------------------------------------------------------------------
alter table public.photos add column if not exists face_attempts     int  not null default 0;
alter table public.photos add column if not exists face_locked_until timestamptz;
alter table public.photos add column if not exists face_model        text;
alter table public.photos add column if not exists face_error        text;
alter table public.photos drop constraint if exists photos_face_attempts_nonneg;
alter table public.photos add constraint photos_face_attempts_nonneg check (face_attempts >= 0);
alter table public.photos drop constraint if exists photos_face_error_len;
alter table public.photos add constraint photos_face_error_len check (face_error is null or char_length(face_error) <= 500);

-- Everything detected so far came from the browser model.
update public.photos set face_model = 'face-api' where face_status = 'done' and face_model is null;

-- Queue order for the worker (pending + failed, oldest first).
create index if not exists photos_face_queue_idx
  on public.photos (created_at) where face_status <> 'done';
-- Re-embedding: photos not yet processed by the current model.
create index if not exists photos_face_model_idx on public.photos (face_model);

alter table public.tags add column if not exists user_marked boolean not null default false;

alter table public.tag_embeddings       add column if not exists embedding_v2 extensions.vector(512);
alter table public.user_face_embeddings add column if not exists embedding_v2 extensions.vector(512);
alter table public.face_rejections      add column if not exists embedding_v2 extensions.vector(512);
alter table public.face_rejections      add column if not exists box jsonb;

-- Rows written by the worker have only a v2 vector. Old functions never see
-- such rows before part B (only the worker RPCs below create them, and the
-- worker is switched on in part B), but every row must still have one vector.
alter table public.tag_embeddings       alter column embedding drop not null;
alter table public.user_face_embeddings alter column embedding drop not null;
alter table public.face_rejections      alter column embedding drop not null;
alter table public.tag_embeddings       drop constraint if exists tag_embeddings_has_vector;
alter table public.tag_embeddings       add  constraint tag_embeddings_has_vector check (embedding is not null or embedding_v2 is not null);
alter table public.user_face_embeddings drop constraint if exists user_face_embeddings_has_vector;
alter table public.user_face_embeddings add  constraint user_face_embeddings_has_vector check (embedding is not null or embedding_v2 is not null);
alter table public.face_rejections      drop constraint if exists face_rejections_has_vector;
alter table public.face_rejections      add  constraint face_rejections_has_vector check (embedding is not null or embedding_v2 is not null);

create index if not exists tag_embeddings_v2_hnsw_idx
  on public.tag_embeddings using hnsw (embedding_v2 extensions.vector_cosine_ops);
create index if not exists user_face_embeddings_v2_hnsw_idx
  on public.user_face_embeddings using hnsw (embedding_v2 extensions.vector_cosine_ops);

-- -----------------------------------------------------------------------------
-- Old (128-d) reference functions: skip rows that have only a v2 vector
-- -----------------------------------------------------------------------------
-- Defensive: with a NULL distance, ingest_photo_faces() would tag a member
-- without a real match. Same bodies as 20261122020000, plus "is not null".
create or replace function public.member_face_references(p_group_id uuid, p_exclude_photo uuid default null)
returns table (user_id uuid, embedding extensions.vector(128))
language sql stable security definer set search_path = public, extensions as $$
  select ufe.user_id, ufe.embedding
    from public.user_face_embeddings ufe
    join public.group_members gm on gm.user_id = ufe.user_id and gm.group_id = p_group_id
   where ufe.embedding is not null
  union all
  select t.user_id, te.embedding
    from public.tags t
    join public.tag_embeddings te on te.tag_id = t.id
    join public.group_members gm  on gm.user_id = t.user_id and gm.group_id = p_group_id
    join public.users u           on u.id = t.user_id and u.face_consent_at is not null
   where t.source = 'manual'
     and t.assigned_by = t.user_id
     and te.embedding is not null
     and (p_exclude_photo is null or t.photo_id <> p_exclude_photo)
$$;

create or replace function public.my_face_references()
returns table (embedding extensions.vector(128))
language sql stable security definer set search_path = public, extensions as $$
  select ufe.embedding from public.user_face_embeddings ufe
   where ufe.user_id = auth.uid() and ufe.embedding is not null
  union all
  select te.embedding
    from public.tags t
    join public.tag_embeddings te on te.tag_id = t.id
    join public.users u           on u.id = t.user_id and u.face_consent_at is not null
   where t.user_id = auth.uid()
     and t.source = 'manual'
     and t.assigned_by = auth.uid()
     and te.embedding is not null
$$;

-- -----------------------------------------------------------------------------
-- face_rejections.box: where the rejected face is in the photo
-- -----------------------------------------------------------------------------
-- Fill it from the rejected face's tag (it stays in the photo as "unknown"
-- after reject_my_tag / dismiss_possible_match), for existing rows and, via
-- trigger, for new ones, without touching those functions.
create or replace function public.face_rejection_fill_box()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  if new.box is null and new.embedding is not null then
    select t.box into new.box
      from public.tags t
      join public.tag_embeddings te on te.tag_id = t.id
     where t.photo_id = new.photo_id and te.embedding is not null
     order by te.embedding <-> new.embedding
     limit 1;
  end if;
  return new;
end $$;

drop trigger if exists face_rejections_fill_box on public.face_rejections;
create trigger face_rejections_fill_box
  before insert on public.face_rejections
  for each row execute function public.face_rejection_fill_box();

update public.face_rejections fr
   set box = (select t.box
                from public.tags t
                join public.tag_embeddings te on te.tag_id = t.id
               where t.photo_id = fr.photo_id and te.embedding is not null
                 and te.embedding operator(extensions.<->) fr.embedding < public.same_face_threshold()
               order by te.embedding operator(extensions.<->) fr.embedding
               limit 1)
 where fr.box is null and fr.embedding is not null;

-- -----------------------------------------------------------------------------
-- v2 matching helpers (internal)
-- -----------------------------------------------------------------------------
-- References of a group's members: enrolled face + faces they confirmed as
-- themselves (consent-gated), as in member_face_references().
create or replace function public.member_face_references_v2(p_group_id uuid, p_exclude_photo uuid default null)
returns table (user_id uuid, embedding extensions.vector(512))
language sql stable security definer set search_path = public, extensions as $$
  select ufe.user_id, ufe.embedding_v2
    from public.user_face_embeddings ufe
    join public.group_members gm on gm.user_id = ufe.user_id and gm.group_id = p_group_id
   where ufe.embedding_v2 is not null
  union all
  select t.user_id, te.embedding_v2
    from public.tags t
    join public.tag_embeddings te on te.tag_id = t.id
    join public.group_members gm  on gm.user_id = t.user_id and gm.group_id = p_group_id
    join public.users u           on u.id = t.user_id and u.face_consent_at is not null
   where t.source = 'manual'
     and t.assigned_by = t.user_id
     and te.embedding_v2 is not null
     and (p_exclude_photo is null or t.photo_id <> p_exclude_photo)
$$;

create or replace function public.is_face_rejected_v2(p_photo_id uuid, p_user_id uuid, p_emb extensions.vector(512))
returns boolean language sql stable security definer set search_path = public, extensions as $$
  select exists (
    select 1 from public.face_rejections fr
     where fr.photo_id = p_photo_id
       and fr.user_id = p_user_id
       and fr.embedding_v2 is not null
       and fr.embedding_v2 <=> p_emb < public.same_face_threshold_v2()
  )
$$;

-- Who is this face? member (not already used in the photo, not rejected),
-- else nearest guest of the group, else nobody (caller creates a guest).
-- skip = the matched member asked to be hidden from this photo: store nothing.
create or replace function public.match_face_v2(
  p_group_id uuid, p_photo_id uuid, p_emb extensions.vector(512), p_used_users uuid[])
returns table (user_id uuid, guest_id uuid, distance real, skip boolean)
language plpgsql security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_threshold real := public.face_match_threshold_v2();
  v_user uuid; v_guest uuid; v_dist real; v_hidden boolean;
begin
  begin
    perform set_config('hnsw.iterative_scan', 'relaxed_order', true);
  exception when others then
    null;  -- older pgvector: exact filtering still works
  end;

  select r.user_id, r.dist::real,
         exists (select 1 from public.photo_hide_requests h where h.photo_id = p_photo_id and h.user_id = r.user_id)
    into v_user, v_dist, v_hidden
    from (select ref.user_id, ref.embedding <=> p_emb as dist
            from public.member_face_references_v2(p_group_id, p_photo_id) ref) r
   where not (r.user_id = any (coalesce(p_used_users, '{}')))
     and not public.is_face_rejected_v2(p_photo_id, r.user_id, p_emb)
   order by r.dist
   limit 1;

  if v_user is not null and v_dist < v_threshold then
    return query select v_user, null::uuid, v_dist, coalesce(v_hidden, false);
    return;
  end if;

  select t.guest_id, (te.embedding_v2 <=> p_emb)::real
    into v_guest, v_dist
    from public.tag_embeddings te
    join public.tags t on t.id = te.tag_id
   where te.group_id = p_group_id and t.guest_id is not null and te.embedding_v2 is not null
   order by te.embedding_v2 <=> p_emb
   limit 1;

  if v_guest is not null and v_dist < v_threshold then
    return query select null::uuid, v_guest, v_dist, false;
  else
    return query select null::uuid, null::uuid, null::real, false;
  end if;
end $$;

create or replace function public.new_event_guest(p_group_id uuid)
returns uuid language sql security definer set search_path = public as $$
  insert into public.event_guests (group_id, guest_number)
  values (p_group_id,
          coalesce((select max(guest_number) from public.event_guests where group_id = p_group_id), 0) + 1)
  returning id
$$;

-- Parse and validate one face from the worker: {box:{x,y,w,h}, score, embedding:[512]}
create or replace function public.face_v2_embedding(p_face jsonb)
returns extensions.vector(512) language plpgsql immutable set search_path = public, extensions as $$
begin
  if jsonb_typeof(p_face -> 'embedding') <> 'array' or jsonb_array_length(p_face -> 'embedding') <> 512 then
    raise exception 'Each face needs a 512-number embedding' using errcode = '22023';
  end if;
  if jsonb_typeof(p_face -> 'box') <> 'object'
     or not (p_face -> 'box') ?& array['x', 'y', 'w', 'h']
     or (p_face #>> '{box,w}')::real <= 0 or (p_face #>> '{box,h}')::real <= 0
     or (p_face #>> '{box,x}')::real < 0 or (p_face #>> '{box,y}')::real < 0
     or (p_face #>> '{box,x}')::real + (p_face #>> '{box,w}')::real > 1.001
     or (p_face #>> '{box,y}')::real + (p_face #>> '{box,h}')::real > 1.001 then
    raise exception 'Each face needs a box inside the photo' using errcode = '22023';
  end if;
  return (p_face ->> 'embedding')::extensions.vector(512);
end $$;

-- -----------------------------------------------------------------------------
-- Worker RPCs (service_role only)
-- -----------------------------------------------------------------------------
-- Lease up to p_limit photos that still need a face scan. A photo whose
-- worker died becomes claimable again when its lease runs out; after
-- face_worker_max_attempts() tries it stays 'failed' for a human to look at.
create or replace function public.worker_claim_photos(p_limit int default 10, p_lease_seconds int default 300)
returns table (id uuid, group_id uuid, storage_key text, thumb_key text, attempt int)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  return query
  with picked as (
    select p.id
      from public.photos p
     where p.face_status <> 'done'
       and p.face_attempts < public.face_worker_max_attempts()
       and (p.face_locked_until is null or p.face_locked_until < now())
     order by p.created_at
     limit least(greatest(coalesce(p_limit, 10), 1), 100)
       for update skip locked
  )
  update public.photos p
     set face_locked_until = now() + make_interval(secs => greatest(coalesce(p_lease_seconds, 300), 30)),
         face_attempts = p.face_attempts + 1
    from picked
   where p.id = picked.id
  returning p.id, p.group_id, p.storage_key, p.thumb_key, p.face_attempts;
end $$;

create or replace function public.worker_fail_photo(p_photo_id uuid, p_error text)
returns void language sql security definer set search_path = public as $$
  update public.photos
     set face_status = 'failed', face_locked_until = null, processed_at = now(),
         face_error = left(coalesce(p_error, 'unknown error'), 500)
   where id = p_photo_id and face_status <> 'done';
$$;

-- Store the worker's faces for a photo and match each one, like
-- ingest_photo_faces() but with v2 vectors. Re-runnable: automatic tags are
-- replaced; manual assignments and hand-marked faces are kept (and a detected
-- face that is one of them is not stored twice).
create or replace function public.worker_ingest_photo_v2(
  p_photo_id uuid, p_faces jsonb, p_width int default null, p_height int default null, p_thumbnail boolean default false)
returns table (tag_id uuid, user_id uuid, guest_id uuid, box jsonb, match_distance real)
language plpgsql security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_photo    public.photos%rowtype;
  v_face     jsonb;
  v_emb      vector(512);
  v_match    record;
  v_guest    uuid;
  v_tag_id   uuid;
  v_used     uuid[];
begin
  select * into v_photo from public.photos where id = p_photo_id;
  if v_photo.id is null then raise exception 'Photo not found' using errcode = 'P0002'; end if;
  if jsonb_typeof(p_faces) <> 'array' then
    raise exception 'faces must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_faces) > 100 then
    raise exception 'Too many faces in one photo (max 100)' using errcode = '22023';
  end if;

  -- Same lock as ingest_photo_faces: guest numbering / clustering per group.
  perform pg_advisory_xact_lock(hashtextextended(v_photo.group_id::text, 0));

  delete from public.tags t where t.photo_id = p_photo_id and t.source = 'auto' and not t.user_marked;
  select coalesce(array_agg(t.user_id) filter (where t.user_id is not null), '{}') into v_used
    from public.tags t where t.photo_id = p_photo_id;

  for v_face in select * from jsonb_array_elements(p_faces) loop
    v_emb := public.face_v2_embedding(v_face);

    if exists (select 1 from public.tags t
                 join public.tag_embeddings te on te.tag_id = t.id
                where t.photo_id = p_photo_id and te.embedding_v2 is not null
                  and te.embedding_v2 <=> v_emb < public.same_face_threshold_v2()) then
      continue;
    end if;

    select * into v_match from public.match_face_v2(v_photo.group_id, p_photo_id, v_emb, v_used);
    if v_match.skip then continue; end if;

    v_guest := v_match.guest_id;
    if v_match.user_id is null and v_guest is null then
      v_guest := public.new_event_guest(v_photo.group_id);
    end if;
    if v_match.user_id is not null then v_used := v_used || v_match.user_id; end if;

    insert into public.tags (photo_id, group_id, user_id, guest_id, box, det_score, match_distance, source, assigned_by)
    values (p_photo_id, v_photo.group_id, v_match.user_id, v_guest, v_face -> 'box',
            nullif(v_face ->> 'score', '')::real, v_match.distance, 'auto', v_photo.uploaded_by)
    returning id into v_tag_id;

    insert into public.tag_embeddings (tag_id, group_id, embedding_v2)
    values (v_tag_id, v_photo.group_id, v_emb);
  end loop;

  update public.photos
     set face_status = 'done',
         face_count = (select count(*) from public.tags t where t.photo_id = p_photo_id),
         processed_at = now(),
         face_model = public.face_worker_model(),
         face_locked_until = null,
         face_error = null,
         width  = coalesce(width,  nullif(p_width,  0)),
         height = coalesce(height, nullif(p_height, 0)),
         thumb_key = case when p_thumbnail then public.thumb_key_for(storage_key) else thumb_key end
   where id = p_photo_id;

  delete from public.event_guests eg
   where eg.group_id = v_photo.group_id
     and not exists (select 1 from public.tags t where t.guest_id = eg.id);

  return query
    select t.id, t.user_id, t.guest_id, t.box, t.match_distance
      from public.tags t where t.photo_id = p_photo_id
     order by t.created_at;
end $$;

-- A face a member boxed by hand (the worker computed its embedding from the
-- box). Matched like any detected face; user_marked keeps it when the photo
-- is processed again even if the detector still can't find it.
create or replace function public.worker_add_manual_face(p_actor uuid, p_photo_id uuid, p_face jsonb)
returns table (tag_id uuid, user_id uuid, guest_id uuid, box jsonb, match_distance real)
language plpgsql security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_photo  public.photos%rowtype;
  v_emb    vector(512);
  v_match  record;
  v_guest  uuid;
  v_tag_id uuid;
  v_used   uuid[];
begin
  select * into v_photo from public.photos where id = p_photo_id;
  if v_photo.id is null
     or not exists (select 1 from public.group_members gm where gm.group_id = v_photo.group_id and gm.user_id = p_actor) then
    raise exception 'Photo not found' using errcode = 'P0002';
  end if;
  v_emb := public.face_v2_embedding(p_face);

  perform pg_advisory_xact_lock(hashtextextended(v_photo.group_id::text, 0));

  if exists (select 1 from public.tags t
               join public.tag_embeddings te on te.tag_id = t.id
              where t.photo_id = p_photo_id and te.embedding_v2 is not null
                and te.embedding_v2 <=> v_emb < public.same_face_threshold_v2()) then
    raise exception 'This face is already marked in the photo' using errcode = '23505';
  end if;

  select coalesce(array_agg(t.user_id) filter (where t.user_id is not null), '{}') into v_used
    from public.tags t where t.photo_id = p_photo_id;
  select * into v_match from public.match_face_v2(v_photo.group_id, p_photo_id, v_emb, v_used);
  if v_match.skip then
    -- Don't reveal who: just refuse, as assign_tag does for hidden people.
    raise exception 'This person asked not to be tagged in this photo' using errcode = '42501';
  end if;

  v_guest := v_match.guest_id;
  if v_match.user_id is null and v_guest is null then
    v_guest := public.new_event_guest(v_photo.group_id);
  end if;

  insert into public.tags (photo_id, group_id, user_id, guest_id, box, det_score, match_distance, source, assigned_by, user_marked)
  values (p_photo_id, v_photo.group_id, v_match.user_id, v_guest, p_face -> 'box',
          nullif(p_face ->> 'score', '')::real, v_match.distance, 'auto', p_actor, true)
  returning id into v_tag_id;

  insert into public.tag_embeddings (tag_id, group_id, embedding_v2)
  values (v_tag_id, v_photo.group_id, v_emb);

  update public.photos
     set face_count = (select count(*) from public.tags t where t.photo_id = p_photo_id)
   where id = p_photo_id;

  return query
    select t.id, t.user_id, t.guest_id, t.box, t.match_distance
      from public.tags t where t.id = v_tag_id;
end $$;

-- Enrollment: the worker computed the mean embedding of the user's selfies.
-- The consent trigger on user_face_embeddings still applies.
create or replace function public.worker_set_face_reference(p_user_id uuid, p_embedding jsonb, p_sample_count int)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare v_emb vector(512);
begin
  if jsonb_typeof(p_embedding) <> 'array' or jsonb_array_length(p_embedding) <> 512 then
    raise exception 'The face profile needs a 512-number embedding' using errcode = '22023';
  end if;
  v_emb := (p_embedding #>> '{}')::vector(512);
  insert into public.user_face_embeddings (user_id, embedding, embedding_v2, model, sample_count)
  values (p_user_id, null, v_emb, public.face_worker_model(), greatest(coalesce(p_sample_count, 1), 1))
  on conflict (user_id) do update
     set embedding = null,  -- an old 128-d vector would no longer describe the same selfies
         embedding_v2 = excluded.embedding_v2,
         model = excluded.model,
         sample_count = excluded.sample_count,
         updated_at = now();
end $$;

-- -----------------------------------------------------------------------------
-- Privileges: internal helpers for nobody, worker RPCs for service_role only
-- -----------------------------------------------------------------------------
revoke execute on function public.face_rejection_fill_box()                                          from public, anon, authenticated;
revoke execute on function public.member_face_references_v2(uuid, uuid)                              from public, anon, authenticated;
revoke execute on function public.is_face_rejected_v2(uuid, uuid, extensions.vector)                 from public, anon, authenticated;
revoke execute on function public.match_face_v2(uuid, uuid, extensions.vector, uuid[])               from public, anon, authenticated;
revoke execute on function public.new_event_guest(uuid)                                              from public, anon, authenticated;
revoke execute on function public.face_v2_embedding(jsonb)                                           from public, anon, authenticated;
revoke execute on function public.worker_claim_photos(int, int)                                      from public, anon, authenticated;
revoke execute on function public.worker_fail_photo(uuid, text)                                      from public, anon, authenticated;
revoke execute on function public.worker_ingest_photo_v2(uuid, jsonb, int, int, boolean)             from public, anon, authenticated;
revoke execute on function public.worker_add_manual_face(uuid, uuid, jsonb)                          from public, anon, authenticated;
revoke execute on function public.worker_set_face_reference(uuid, jsonb, int)                        from public, anon, authenticated;

grant execute on function public.worker_claim_photos(int, int)                                       to service_role;
grant execute on function public.worker_fail_photo(uuid, text)                                       to service_role;
grant execute on function public.worker_ingest_photo_v2(uuid, jsonb, int, int, boolean)              to service_role;
grant execute on function public.worker_add_manual_face(uuid, uuid, jsonb)                           to service_role;
grant execute on function public.worker_set_face_reference(uuid, jsonb, int)                         to service_role;

grant execute on function public.face_match_threshold_v2() to authenticated, service_role;
grant execute on function public.same_face_threshold_v2()  to authenticated, service_role;
grant execute on function public.face_worker_model()        to authenticated, service_role;
