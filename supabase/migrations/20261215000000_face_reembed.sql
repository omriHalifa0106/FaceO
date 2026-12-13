-- =============================================================================
-- FaceO — re-embedding existing photos with the server model (additive)
--
-- Every photo the browser model processed (face_status 'done', face_model
-- not the worker's) is analysed again by the worker. Existing tags keep their
-- identity (member / guest / name / manual work); only vectors and boxes move
-- to the new model. Three phases, all service_role only:
--
--   1. per photo   worker_reembed_claim -> worker_reembed_photo
--                  The worker maps each existing tag to a newly detected face by
--                  box overlap and sends its 512-d embedding. A tag with no
--                  face behind it is deleted only if nobody would miss it (an
--                  automatic, unnamed guest or unknown: a browser false
--                  positive). Faces the old model missed are parked in
--                  face_reembed_extras: matching them needs every reference
--                  to be v2 first.
--   2. users       worker_reembed_user_references: a v2 face profile from each
--                  member's re-embedded faces (self-confirmed or strong
--                  matches). Selfies were never stored, so members without
--                  enough faces keep embedding_v2 NULL = must re-enroll.
--   3. finish      worker_reembed_finish: match the parked faces, give every
--                  "not me" a v2 vector by position, clean up.
--
-- Photos the old app uploads meanwhile are simply more phase-1 candidates.
-- =============================================================================

create table if not exists public.face_reembed_extras (
  id           uuid primary key default gen_random_uuid(),
  photo_id     uuid not null references public.photos(id) on delete cascade,
  group_id     uuid not null references public.groups(id) on delete cascade,
  box          jsonb not null,
  det_score    real,
  embedding_v2 extensions.vector(512) not null,
  created_at   timestamptz not null default now()
);
create index if not exists face_reembed_extras_photo_idx on public.face_reembed_extras (photo_id);
create index if not exists face_reembed_extras_group_idx on public.face_reembed_extras (group_id);
alter table public.face_reembed_extras enable row level security;
-- Deliberately no policies: biometric staging data, worker only.
revoke all on public.face_reembed_extras from anon, authenticated;

-- Intersection over union of two {x,y,w,h} boxes (0..1).
create or replace function public.box_iou(a jsonb, b jsonb)
returns real language sql immutable as $$
  with v as (
    select (a->>'x')::real ax, (a->>'y')::real ay, (a->>'w')::real aw, (a->>'h')::real ah,
           (b->>'x')::real bx, (b->>'y')::real by_, (b->>'w')::real bw, (b->>'h')::real bh
  ), i as (
    select greatest(0, least(ax + aw, bx + bw) - greatest(ax, bx))
         * greatest(0, least(ay + ah, by_ + bh) - greatest(ay, by_)) as inter, aw * ah + bw * bh as total
      from v
  )
  select case when total - inter > 0 then (inter / (total - inter))::real else 0 end from i
$$;

-- Unit-length copy of a vector (pgvector's l2_normalize needs >= 0.7).
create or replace function public.vector_unit(v extensions.vector)
returns extensions.vector language sql immutable set search_path = public, extensions as $$
  select case when n > 0
              then (select array_agg(x / n order by i) from unnest(v::real[]) with ordinality u(x, i))::vector
         end
    from (select vector_norm(v) as n) s
$$;

-- Photos still holding browser-model vectors.
create or replace function public.needs_reembed(p public.photos)
returns boolean language sql stable as $$
  select p.face_status = 'done' and p.face_model is distinct from public.face_worker_model()
$$;

-- A tag the worker must keep even if no face is found behind it.
create or replace function public.reembed_tag_protected(t public.tags)
returns boolean language sql stable set search_path = public as $$
  select t.source = 'manual' or t.user_marked or t.user_id is not null
      or exists (select 1 from public.event_guests g where g.id = t.guest_id and g.display_name is not null)
$$;

create or replace function public.reembed_photo_tags(p_photo_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'box', t.box, 'protected', public.reembed_tag_protected(t))
                            order by t.created_at), '[]'::jsonb)
    from public.tags t where t.photo_id = p_photo_id
$$;

-- -----------------------------------------------------------------------------
-- Phase 1
-- -----------------------------------------------------------------------------
-- Lease photos to re-embed (p_preview: read-only peek, nothing leased).
create or replace function public.worker_reembed_claim(p_limit int default 4, p_lease_seconds int default 300, p_preview boolean default false)
returns table (id uuid, group_id uuid, storage_key text, thumb_key text, tags jsonb)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_limit int := least(greatest(coalesce(p_limit, 4), 1), 100);
begin
  if p_preview then
    return query
      select p.id, p.group_id, p.storage_key, p.thumb_key, public.reembed_photo_tags(p.id)
        from public.photos p
       where public.needs_reembed(p)
       order by p.created_at
       limit v_limit;
    return;
  end if;

  return query
  with picked as (
    select p.id
      from public.photos p
     where public.needs_reembed(p)
       and p.face_attempts < public.face_worker_max_attempts()
       and (p.face_locked_until is null or p.face_locked_until < now())
     order by p.created_at
     limit v_limit
       for update skip locked
  ), leased as (
    update public.photos p
       set face_locked_until = now() + make_interval(secs => greatest(coalesce(p_lease_seconds, 300), 30)),
           face_attempts = p.face_attempts + 1
      from picked
     where p.id = picked.id
    returning p.id, p.group_id, p.storage_key, p.thumb_key
  )
  select l.id, l.group_id, l.storage_key, l.thumb_key, public.reembed_photo_tags(l.id) from leased l;
end $$;

-- Store one photo's re-embedding.
--   p_tags    [{id, box, score, embedding}]  existing tags -> their new face
--   p_delete  tag ids with no face behind them (refused for protected tags)
--   p_extras  [{box, score, embedding}]      faces the old model missed
create or replace function public.worker_reembed_photo(
  p_photo_id uuid, p_tags jsonb, p_delete uuid[], p_extras jsonb,
  p_width int default null, p_height int default null, p_thumbnail boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_photo   public.photos%rowtype;
  v_item    jsonb;
  v_emb     vector(512);
  v_tag     public.tags%rowtype;
  v_updated int := 0;
  v_deleted int := 0;
  v_extras  int := 0;
  v_missing int;
begin
  select * into v_photo from public.photos where id = p_photo_id;
  if v_photo.id is null then raise exception 'Photo not found' using errcode = 'P0002'; end if;
  if jsonb_typeof(p_tags) <> 'array' or jsonb_typeof(p_extras) <> 'array' then
    raise exception 'tags and extras must be JSON arrays' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_photo.group_id::text, 0));

  for v_item in select * from jsonb_array_elements(p_tags) loop
    v_emb := public.face_v2_embedding(v_item);
    select * into v_tag from public.tags t where t.id = (v_item->>'id')::uuid and t.photo_id = p_photo_id;
    if v_tag.id is null then continue; end if;  -- deleted meanwhile (user action): skip
    update public.tags
       set box = v_item->'box',
           det_score = coalesce(nullif(v_item->>'score', '')::real, det_score)
     where id = v_tag.id;
    insert into public.tag_embeddings (tag_id, group_id, embedding_v2)
    values (v_tag.id, v_tag.group_id, v_emb)
    on conflict (tag_id) do update set embedding_v2 = excluded.embedding_v2;
    v_updated := v_updated + 1;
  end loop;

  delete from public.tags t
   where t.photo_id = p_photo_id
     and t.id = any (coalesce(p_delete, '{}'))
     and not public.reembed_tag_protected(t);
  get diagnostics v_deleted = row_count;

  -- Re-runnable: replace this photo's parked faces.
  delete from public.face_reembed_extras e where e.photo_id = p_photo_id;
  for v_item in select * from jsonb_array_elements(p_extras) loop
    v_emb := public.face_v2_embedding(v_item);
    insert into public.face_reembed_extras (photo_id, group_id, box, det_score, embedding_v2)
    values (p_photo_id, v_photo.group_id, v_item->'box', nullif(v_item->>'score', '')::real, v_emb);
    v_extras := v_extras + 1;
  end loop;

  update public.photos
     set face_model = public.face_worker_model(),
         face_locked_until = null,
         face_attempts = 0,
         face_error = null,
         face_count = (select count(*) from public.tags t where t.photo_id = p_photo_id),
         width  = coalesce(width,  nullif(p_width,  0)),
         height = coalesce(height, nullif(p_height, 0)),
         thumb_key = case when p_thumbnail then public.thumb_key_for(storage_key) else thumb_key end
   where id = p_photo_id;

  delete from public.event_guests eg
   where eg.group_id = v_photo.group_id
     and not exists (select 1 from public.tags t where t.guest_id = eg.id);

  -- Tags the worker neither re-embedded nor deleted (should be 0).
  select count(*) into v_missing
    from public.tags t
    left join public.tag_embeddings te on te.tag_id = t.id
   where t.photo_id = p_photo_id and te.embedding_v2 is null;

  return jsonb_build_object('updated', v_updated, 'deleted', v_deleted, 'extras', v_extras, 'missing', v_missing);
end $$;

-- Give a leased photo back after an error (retried until face_worker_max_attempts()).
create or replace function public.worker_reembed_release(p_photo_id uuid, p_error text)
returns void language sql security definer set search_path = public as $$
  update public.photos
     set face_locked_until = null, face_error = left(coalesce(p_error, 'unknown error'), 500)
   where id = p_photo_id;
$$;

-- -----------------------------------------------------------------------------
-- Phase 2: v2 face profiles from re-embedded faces
-- -----------------------------------------------------------------------------
-- Faces counted: confirmed by the member themselves, or matched by the old
-- model closer than p_max_old_distance (its threshold was 0.5). Outliers
-- (further than p_max_spread from the first mean) are dropped before the
-- final mean. Fewer than p_min_faces left -> no profile (must re-enroll).
create or replace function public.worker_reembed_user_references(
  p_min_faces int default 2, p_max_old_distance real default 0.4, p_max_spread real default 0.6)
returns table (user_id uuid, faces int, derived boolean)
language plpgsql security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_user  uuid;
  v_mean  vector(512);
  v_count int;
begin
  for v_user in
    select ufe.user_id from public.user_face_embeddings ufe where ufe.embedding_v2 is null
  loop
    with faces as (
      select te.embedding_v2 as e
        from public.tags t
        join public.tag_embeddings te on te.tag_id = t.id
       where t.user_id = v_user
         and te.embedding_v2 is not null
         and ((t.source = 'manual' and t.assigned_by = v_user)
              or (t.source = 'auto' and t.match_distance is not null and t.match_distance < p_max_old_distance))
    ), first_mean as (
      select public.vector_unit(avg(e)) as m from faces
    )
    select public.vector_unit(avg(f.e)), count(*)::int into v_mean, v_count
      from faces f, first_mean fm
     where fm.m is not null and (f.e <=> fm.m) <= p_max_spread;

    if v_count >= p_min_faces then
      update public.user_face_embeddings
         set embedding_v2 = v_mean, model = public.face_worker_model(), sample_count = v_count, updated_at = now()
       where user_face_embeddings.user_id = v_user;
      return query select v_user, v_count, true;
    else
      return query select v_user, coalesce(v_count, 0), false;
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Phase 3
-- -----------------------------------------------------------------------------
create or replace function public.worker_reembed_finish(p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_left     int;
  v_extra    public.face_reembed_extras%rowtype;
  v_match    record;
  v_used     uuid[];
  v_guest    uuid;
  v_tag_id   uuid;
  v_added    int := 0;
  v_skipped  int := 0;
  v_rej      int;
  v_rej_left int;
  v_photos   uuid[];
begin
  select count(*) into v_left from public.photos p where public.needs_reembed(p);
  if v_left > 0 and not coalesce(p_force, false) then
    raise exception 'Re-embedding is not finished: % photos left', v_left using errcode = '55000';
  end if;

  -- Members who enrolled with the old app since phase 2.
  perform public.worker_reembed_user_references();

  select coalesce(array_agg(distinct e.photo_id), '{}') into v_photos from public.face_reembed_extras e;

  for v_extra in select * from public.face_reembed_extras e order by e.photo_id, e.created_at loop
    perform pg_advisory_xact_lock(hashtextextended(v_extra.group_id::text, 0));
    if exists (select 1 from public.tags t join public.tag_embeddings te on te.tag_id = t.id
                where t.photo_id = v_extra.photo_id and te.embedding_v2 is not null
                  and te.embedding_v2 <=> v_extra.embedding_v2 < public.same_face_threshold_v2()) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    select coalesce(array_agg(t.user_id) filter (where t.user_id is not null), '{}') into v_used
      from public.tags t where t.photo_id = v_extra.photo_id;
    select * into v_match from public.match_face_v2(v_extra.group_id, v_extra.photo_id, v_extra.embedding_v2, v_used);
    if v_match.skip then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_guest := v_match.guest_id;
    if v_match.user_id is null and v_guest is null then
      v_guest := public.new_event_guest(v_extra.group_id);
    end if;
    insert into public.tags (photo_id, group_id, user_id, guest_id, box, det_score, match_distance, source, assigned_by)
    select v_extra.photo_id, v_extra.group_id, v_match.user_id, v_guest, v_extra.box, v_extra.det_score,
           v_match.distance, 'auto', p.uploaded_by
      from public.photos p where p.id = v_extra.photo_id
    returning id into v_tag_id;
    insert into public.tag_embeddings (tag_id, group_id, embedding_v2) values (v_tag_id, v_extra.group_id, v_extra.embedding_v2);
    v_added := v_added + 1;
  end loop;

  update public.photos p
     set face_count = (select count(*) from public.tags t where t.photo_id = p.id)
   where p.id = any (v_photos);
  delete from public.face_reembed_extras e where e.photo_id = any (v_photos);

  -- "Not me": the face at the same place in the photo, now with a v2 vector.
  update public.face_rejections fr
     set embedding_v2 = m.embedding_v2
    from (
      select distinct on (fr2.id) fr2.id, te.embedding_v2
        from public.face_rejections fr2
        join public.tags t on t.photo_id = fr2.photo_id
        join public.tag_embeddings te on te.tag_id = t.id and te.embedding_v2 is not null
       where fr2.embedding_v2 is null and fr2.box is not null
         and public.box_iou(t.box, fr2.box) >= 0.3
       order by fr2.id, public.box_iou(t.box, fr2.box) desc
    ) m
   where fr.id = m.id;
  get diagnostics v_rej = row_count;
  select count(*) into v_rej_left from public.face_rejections fr where fr.embedding_v2 is null;

  return jsonb_build_object(
    'photos_left', v_left,
    'extra_faces_added', v_added,
    'extra_faces_skipped', v_skipped,
    'rejections_mapped', v_rej,
    'rejections_unmapped', v_rej_left,
    'users_needing_reenroll', (select count(*) from public.user_face_embeddings where embedding_v2 is null)
  );
end $$;

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke execute on function public.vector_unit(extensions.vector)                          from public, anon, authenticated;
grant  execute on function public.vector_unit(extensions.vector)                          to service_role;
revoke execute on function public.box_iou(jsonb, jsonb)                                   from public, anon;
grant  execute on function public.box_iou(jsonb, jsonb)                                   to authenticated, service_role;
revoke execute on function public.needs_reembed(public.photos)                            from public, anon, authenticated;
revoke execute on function public.reembed_tag_protected(public.tags)                      from public, anon, authenticated;
revoke execute on function public.reembed_photo_tags(uuid)                                from public, anon, authenticated;
revoke execute on function public.worker_reembed_claim(int, int, boolean)                 from public, anon, authenticated;
revoke execute on function public.worker_reembed_photo(uuid, jsonb, uuid[], jsonb, int, int, boolean) from public, anon, authenticated;
revoke execute on function public.worker_reembed_release(uuid, text)                      from public, anon, authenticated;
revoke execute on function public.worker_reembed_user_references(int, real, real)         from public, anon, authenticated;
revoke execute on function public.worker_reembed_finish(boolean)                          from public, anon, authenticated;

grant execute on function public.needs_reembed(public.photos)                             to service_role;
grant execute on function public.reembed_tag_protected(public.tags)                       to service_role;
grant execute on function public.reembed_photo_tags(uuid)                                 to service_role;
grant execute on function public.worker_reembed_claim(int, int, boolean)                  to service_role;
grant execute on function public.worker_reembed_photo(uuid, jsonb, uuid[], jsonb, int, int, boolean) to service_role;
grant execute on function public.worker_reembed_release(uuid, text)                       to service_role;
grant execute on function public.worker_reembed_user_references(int, real, real)          to service_role;
grant execute on function public.worker_reembed_finish(boolean)                           to service_role;
