-- =============================================================================
-- FaceO — "Not me"
--
-- A member who was tagged on a face that isn't theirs can say so. The tag is
-- released (the face becomes "unknown", so it can still match someone else)
-- and a rejection is stored so the matcher never puts that member on that
-- face again: not on re-scan, not via resolve_my_guest_tags, not via merges,
-- and nobody else can manually tag them there either.
--
-- The rejection keeps the face's embedding (not the tag id) because a re-scan
-- deletes and recreates automatic tags; the same face in the same photo comes
-- back with a near-identical descriptor, recognised by same_face_threshold().
--
-- Biometric data: face_rejections, like tag_embeddings, has RLS enabled and
-- NO policies, so clients can neither read nor write it. Only the SECURITY
-- DEFINER functions below touch it.
-- =============================================================================

create table if not exists public.face_rejections (
  id         uuid primary key default gen_random_uuid(),
  photo_id   uuid not null references public.photos(id) on delete cascade,
  group_id   uuid not null references public.groups(id) on delete cascade,
  user_id    uuid not null references public.users(id)  on delete cascade,
  embedding  extensions.vector(128) not null,
  created_at timestamptz not null default now()
);
-- Lookups are always "this photo + this user", then a distance check over a
-- handful of rows, so a btree is enough (no vector index needed).
create index if not exists face_rejections_photo_user_idx on public.face_rejections (photo_id, user_id);
create index if not exists face_rejections_user_idx       on public.face_rejections (user_id);
create index if not exists face_rejections_group_idx      on public.face_rejections (group_id);

alter table public.face_rejections enable row level security;
-- Deliberately no policies: deny-all for anon/authenticated.
revoke all on public.face_rejections from anon, authenticated;

-- Max L2 distance between two descriptors of the SAME detected face
-- (re-scans, tiling differences). Different people are typically > 0.4.
create or replace function public.same_face_threshold()
returns real language sql immutable as $$ select 0.15::real $$;

-- Did p_user_id say "not me" for this face (p_emb) in this photo?
create or replace function public.is_face_rejected(p_photo_id uuid, p_user_id uuid, p_emb extensions.vector(128))
returns boolean language sql stable security definer set search_path = public, extensions as $$
  select exists (
    select 1 from public.face_rejections fr
     where fr.photo_id = p_photo_id
       and fr.user_id = p_user_id
       and fr.embedding <-> p_emb < public.same_face_threshold()
  )
$$;

-- "This isn't me": only for a face currently tagged as the caller.
create or replace function public.reject_my_tag(p_tag_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare v_tag public.tags%rowtype; v_emb vector(128);
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;

  select * into v_tag from public.tags where id = p_tag_id;
  if v_tag.id is null or v_tag.user_id is distinct from auth.uid() then
    raise exception 'Tag not found' using errcode = 'P0002';
  end if;

  select te.embedding into v_emb from public.tag_embeddings te where te.tag_id = p_tag_id;
  if v_emb is not null and not public.is_face_rejected(v_tag.photo_id, auth.uid(), v_emb) then
    insert into public.face_rejections (photo_id, group_id, user_id, embedding)
    values (v_tag.photo_id, v_tag.group_id, auth.uid(), v_emb);
  end if;

  -- Release the face. It stays in the photo as "unknown" so it can still be
  -- matched to whoever it really is. A wrong self-confirmed reference is
  -- dropped too, because it is no longer tagged as the caller.
  -- source = 'auto': a re-scan replaces it like any automatic tag (the
  -- rejection above keeps the caller off it); 'manual' would survive the
  -- re-scan and the face would be ingested a second time.
  update public.tags
     set user_id = null, guest_id = null, source = 'auto',
         match_distance = null, assigned_by = auth.uid()
   where id = p_tag_id;
end $$;

-- -----------------------------------------------------------------------------
-- Matching functions: respect rejections (otherwise unchanged from
-- 20261122020000_learn_from_confirmed_tags.sql, except ingest_photo_faces
-- also no longer duplicates a face that already has a surviving manual tag)
-- -----------------------------------------------------------------------------

create or replace function public.ingest_photo_faces(p_photo_id uuid, p_faces jsonb)
returns table (tag_id uuid, user_id uuid, guest_id uuid, box jsonb, match_distance real)
language plpgsql security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_uid        uuid := auth.uid();
  v_group_id   uuid;
  v_face       jsonb;
  v_emb        vector(128);
  v_threshold  real := public.face_match_threshold();
  v_match_user uuid;
  v_match_guest uuid;
  v_dist       real;
  v_tag_id     uuid;
  v_used_users uuid[] := '{}';
  v_hidden     boolean;
  v_count      int := 0;
begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;

  select p.group_id into v_group_id from public.photos p where p.id = p_photo_id;
  if v_group_id is null or not public.is_group_member(v_group_id) then
    raise exception 'Photo not found' using errcode = 'P0002';
  end if;

  if jsonb_typeof(p_faces) <> 'array' then
    raise exception 'faces must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_faces) > 100 then
    raise exception 'Too many faces in one photo (max 100)' using errcode = '22023';
  end if;

  -- Serialise ingestion per group so guest numbering / clustering is consistent
  perform pg_advisory_xact_lock(hashtextextended(v_group_id::text, 0));

  -- Idempotent re-processing: replace previous automatic tags for this photo
  delete from public.tags t where t.photo_id = p_photo_id and t.source = 'auto';
  select coalesce(array_agg(t.user_id), '{}') into v_used_users
    from public.tags t where t.photo_id = p_photo_id and t.user_id is not null;

  -- Use HNSW iterative scans when available (pgvector >= 0.8) so filtered
  -- nearest-neighbour queries don't come back empty.
  begin
    perform set_config('hnsw.iterative_scan', 'relaxed_order', true);
  exception when others then
    null;  -- older pgvector: exact filtering still works, just without the hint
  end;

  for v_face in select * from jsonb_array_elements(p_faces) loop
    if jsonb_typeof(v_face -> 'embedding') <> 'array'
       or jsonb_array_length(v_face -> 'embedding') <> 128 then
      raise exception 'Each face needs a 128-number embedding' using errcode = '22023';
    end if;
    if jsonb_typeof(v_face -> 'box') <> 'object' then
      raise exception 'Each face needs a box' using errcode = '22023';
    end if;

    v_emb := (v_face ->> 'embedding')::vector(128);
    v_match_user := null; v_match_guest := null; v_dist := null;

    -- Manual tags survive a re-scan (deleted above are only 'auto' ones):
    -- don't ingest the same face a second time next to them.
    if exists (select 1 from public.tags t
                 join public.tag_embeddings te on te.tag_id = t.id
                where t.photo_id = p_photo_id
                  and te.embedding <-> v_emb < public.same_face_threshold()) then
      continue;
    end if;

    -- 1) group members: enrolled reference face OR any face they confirmed
    --    as themselves (see public.member_face_references)
    select r.user_id, r.dist::real,
           exists (select 1 from public.photo_hide_requests h where h.photo_id = p_photo_id and h.user_id = r.user_id)
      into v_match_user, v_dist, v_hidden
      from (
        select ref.user_id, ref.embedding <-> v_emb as dist
          from public.member_face_references(v_group_id, p_photo_id) ref
      ) r
     where not (r.user_id = any (v_used_users))
       -- this member said "not me" for this face in this photo
       and not public.is_face_rejected(p_photo_id, r.user_id, v_emb)
     order by r.dist
     limit 1;

    -- This person asked not to be tagged in this photo: store nothing about
    -- their face here (no tag, no embedding, no guest).
    if v_match_user is not null and v_dist < v_threshold and v_hidden then
      continue;
    end if;

    if v_match_user is null or v_dist >= v_threshold then
      v_match_user := null;

      -- 2) existing guests in this group
      select t.guest_id, (te.embedding <-> v_emb)::real
        into v_match_guest, v_dist
        from public.tag_embeddings te
        join public.tags t on t.id = te.tag_id
       where te.group_id = v_group_id and t.guest_id is not null
       order by te.embedding <-> v_emb
       limit 1;

      if v_match_guest is null or v_dist >= v_threshold then
        -- 3) new guest
        insert into public.event_guests (group_id, guest_number)
        values (v_group_id,
                coalesce((select max(guest_number) from public.event_guests where group_id = v_group_id), 0) + 1)
        returning id into v_match_guest;
        v_dist := null;
      end if;
    else
      v_used_users := v_used_users || v_match_user;
    end if;

    insert into public.tags (photo_id, group_id, user_id, guest_id, box, det_score, match_distance, source, assigned_by)
    values (p_photo_id, v_group_id, v_match_user, v_match_guest,
            v_face -> 'box', nullif(v_face ->> 'score', '')::real, v_dist, 'auto', v_uid)
    returning id into v_tag_id;

    insert into public.tag_embeddings (tag_id, group_id, embedding)
    values (v_tag_id, v_group_id, v_emb);

    v_count := v_count + 1;
  end loop;

  update public.photos
     set face_status = 'done',
         face_count = (select count(*) from public.tags t where t.photo_id = p_photo_id),
         processed_at = now()
   where id = p_photo_id;

  -- remove guests orphaned by the re-processing above
  delete from public.event_guests eg
   where eg.group_id = v_group_id
     and not exists (select 1 from public.tags t where t.guest_id = eg.id);

  return query
    select t.id, t.user_id, t.guest_id, t.box, t.match_distance
      from public.tags t where t.photo_id = p_photo_id
     order by t.created_at;
end $$;

create or replace function public.resolve_my_guest_tags(p_group_id uuid default null)
returns integer language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid   uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if not exists (select 1 from public.my_face_references()) then return 0; end if;

  with refs as materialized (
    select embedding from public.my_face_references()
  ),
  candidates as (
    select t.id, t.photo_id, t.guest_id, d.dist,
           row_number() over (partition by t.photo_id order by d.dist) as rn
    from public.tags t
    join public.tag_embeddings te on te.tag_id = t.id
    join public.group_members gm  on gm.group_id = t.group_id and gm.user_id = v_uid
    cross join lateral (select min(te.embedding <-> r.embedding) as dist from refs r) d
    where t.user_id is null
      and not exists (select 1 from public.photo_hide_requests h where h.photo_id = t.photo_id and h.user_id = v_uid)
      and not public.is_face_rejected(t.photo_id, v_uid, te.embedding)
      and (p_group_id is null or t.group_id = p_group_id)
      and d.dist < public.face_match_threshold()
  ),
  -- at most one face per photo, and never if the user is already in that photo
  chosen as (
    select c.* from candidates c
    where c.rn = 1
      and not exists (select 1 from public.tags x where x.photo_id = c.photo_id and x.user_id = v_uid)
  ),
  upd as (
    update public.tags t
       set user_id = v_uid, guest_id = null, match_distance = c.dist, source = 'auto'
      from chosen c
     where t.id = c.id
    returning c.guest_id
  )
  select count(*) into v_count from upd;

  -- drop guests that no longer own any face
  delete from public.event_guests eg
   where eg.group_id in (select group_id from public.group_members where user_id = v_uid)
     and (p_group_id is null or eg.group_id = p_group_id)
     and not exists (select 1 from public.tags t where t.guest_id = eg.id);

  return v_count;
end $$;

create or replace function public.merge_guest(p_guest_id uuid, p_user_id uuid default null, p_into_guest_id uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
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
    -- photos already containing the user keep the face as unassigned
    update public.tags t set guest_id = null, source = 'manual', assigned_by = auth.uid()
     where t.guest_id = p_guest_id
       and (exists (select 1 from public.tags x where x.photo_id = t.photo_id and x.user_id = p_user_id)
            or exists (select 1 from public.photo_hide_requests h where h.photo_id = t.photo_id and h.user_id = p_user_id)
            or exists (select 1 from public.tag_embeddings te
                        where te.tag_id = t.id and public.is_face_rejected(t.photo_id, p_user_id, te.embedding)));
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

  -- Identifying a guest as myself teaches the matcher: re-check the group's
  -- other unassigned faces against my (now larger) set of references.
  if p_user_id = auth.uid() then
    perform public.resolve_my_guest_tags(v_group_id);
  end if;
  return v_count;
end $$;

create or replace function public.assign_tag(p_tag_id uuid, p_user_id uuid default null, p_guest_id uuid default null)
returns integer language plpgsql security definer set search_path = public, extensions as $$
declare v_tag public.tags%rowtype; v_emb vector(128);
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
    select te.embedding into v_emb from public.tag_embeddings te where te.tag_id = p_tag_id;
    if v_emb is not null and public.is_face_rejected(v_tag.photo_id, p_user_id, v_emb) then
      if p_user_id = auth.uid() then
        -- changed my mind: tagging myself overrides my own earlier "not me"
        delete from public.face_rejections fr
         where fr.photo_id = v_tag.photo_id and fr.user_id = p_user_id
           and fr.embedding <-> v_emb < public.same_face_threshold();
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

  -- Tagging myself teaches the matcher; return how many more faces it found.
  if p_user_id is not null and p_user_id = auth.uid() then
    return public.resolve_my_guest_tags(v_tag.group_id);
  end if;
  return 0;
end $$;

revoke execute on function public.same_face_threshold()                              from public, anon;
grant  execute on function public.same_face_threshold()                              to authenticated;
-- Internal helper: never callable from the client (it would probe biometric matches).
revoke execute on function public.is_face_rejected(uuid, uuid, extensions.vector)    from public, anon, authenticated;

revoke execute on function public.reject_my_tag(uuid)                                from public, anon;
grant  execute on function public.reject_my_tag(uuid)                                to authenticated;
revoke execute on function public.assign_tag(uuid, uuid, uuid)                       from public, anon;
grant  execute on function public.assign_tag(uuid, uuid, uuid)                       to authenticated;
grant  execute on function public.resolve_my_guest_tags(uuid)                        to authenticated;
