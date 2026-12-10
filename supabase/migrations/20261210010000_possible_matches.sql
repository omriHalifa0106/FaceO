-- =============================================================================
-- FaceO — "Maybe you?" (borderline matches)
--
-- Automatic tagging only accepts faces closer than face_match_threshold()
-- (0.5) to one of the member's references. Poor light, profile shots or
-- sunglasses often land just above it. These functions let a member look at
-- those near misses on demand and confirm or dismiss them:
--
--   list_my_possible_matches  faces just above the threshold (never tagged ones)
--   dismiss_possible_match    "No": stored as a face_rejection, never shown again
--   confirming ("Yes") is the existing assign_tag(tag, me), which also adds
--   the face to the member's references (learn_from_confirmed_tags).
--
-- Privacy: only faces in groups the caller belongs to, only faces nobody is
-- tagged on, and only a distance comes back, never an embedding.
-- =============================================================================

-- Loosest distance a client may ask for. Past this, "matches" are mostly
-- strangers and the list would just be noise.
create or replace function public.max_possible_match_distance()
returns real language sql immutable as $$ select 0.65::real $$;

create or replace function public.list_my_possible_matches(
  p_group_id     uuid default null,
  p_max_distance real default 0.6,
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
  v_uid uuid := auth.uid();
  v_max real := least(coalesce(p_max_distance, 0.6), public.max_possible_match_distance());
begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if p_group_id is not null and not public.is_group_member(p_group_id) then
    raise exception 'Group not found' using errcode = 'P0002';
  end if;

  return query
  with refs as materialized (
    select r.embedding from public.my_face_references() r
  ),
  candidates as (
    select t.id as tag_id, t.photo_id, t.group_id, t.box, d.dist,
           row_number() over (partition by t.photo_id order by d.dist) as rn
      from public.tags t
      join public.tag_embeddings te on te.tag_id = t.id
      join public.group_members gm  on gm.group_id = t.group_id and gm.user_id = v_uid
      cross join lateral (select min(te.embedding <-> r.embedding) as dist from refs r) d
     where t.user_id is null                                   -- nobody is tagged on this face
       and (p_group_id is null or t.group_id = p_group_id)
       and d.dist >= public.face_match_threshold()             -- below it, it'd be tagged already
       and d.dist <  v_max
       and not exists (select 1 from public.tags x
                        where x.photo_id = t.photo_id and x.user_id = v_uid)       -- already in it
       and not exists (select 1 from public.photo_hide_requests h
                        where h.photo_id = t.photo_id and h.user_id = v_uid)       -- hid from it
       and not public.is_face_rejected(t.photo_id, v_uid, te.embedding)            -- said no before
  )
  select c.tag_id, c.photo_id, c.group_id, c.box, round(c.dist::numeric, 3)::real,
         p.storage_key, p.thumb_key
    from candidates c
    join public.photos p on p.id = c.photo_id
   where c.rn = 1                                              -- best face per photo
   order by c.dist, p.created_at desc
   limit least(greatest(coalesce(p_limit, 60), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
end $$;

-- "No, that's not me" on a suggested face: never suggest or auto-tag it again.
create or replace function public.dismiss_possible_match(p_tag_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare v_tag public.tags%rowtype; v_emb vector(128);
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;

  select * into v_tag from public.tags where id = p_tag_id;
  if v_tag.id is null or not public.is_group_member(v_tag.group_id) then
    raise exception 'Tag not found' using errcode = 'P0002';
  end if;

  select te.embedding into v_emb from public.tag_embeddings te where te.tag_id = p_tag_id;
  if v_emb is null or public.is_face_rejected(v_tag.photo_id, auth.uid(), v_emb) then
    return;
  end if;

  insert into public.face_rejections (photo_id, group_id, user_id, embedding)
  values (v_tag.photo_id, v_tag.group_id, auth.uid(), v_emb);
end $$;

revoke execute on function public.max_possible_match_distance()                    from public, anon;
grant  execute on function public.max_possible_match_distance()                    to authenticated;
revoke execute on function public.list_my_possible_matches(uuid, real, int, int)   from public, anon;
grant  execute on function public.list_my_possible_matches(uuid, real, int, int)   to authenticated;
revoke execute on function public.dismiss_possible_match(uuid)                      from public, anon;
grant  execute on function public.dismiss_possible_match(uuid)                      to authenticated;
