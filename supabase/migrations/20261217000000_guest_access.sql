-- =============================================================================
-- FaceO — guests without an account ("selfie at the door")
--
-- A guest scans the event QR, signs in anonymously (Supabase Anonymous
-- Sign-In), gives consent, joins the group and takes a selfie. The anonymous
-- user is a regular auth.users row (is_anonymous = true) with the
-- 'authenticated' role, so joining, consent and enrollment work unchanged.
--
-- What a guest may do, by design:
--   * see the groups they joined, and ONLY the photos they are tagged in
--   * see only their own faces in those photos, and say "not me"
--   * NOT upload, create groups, see other members, guests or "Maybe you?"
--
-- How: is_group_member() now means "full member" and is false for anonymous
-- users, so every policy and RPC that checks it locks guests out by default.
-- is_group_participant() (any membership row) opens only the guest paths.
--
-- Converting to a real account (add e-mail or link Google) keeps the same
-- user id, so nothing has to move. The client must refresh the session after
-- converting: the old JWT still says is_anonymous = true.
--
-- Guests who never convert are deleted after 30 days (pg_cron); their faces
-- go back to "Guest N" in each group and their face profile is removed.
-- Guests do not count towards a plan's member cap.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
-- Is the caller an anonymous (guest) user? Read from the JWT: cheap in RLS.
create or replace function public.is_anonymous_caller()
returns boolean language sql stable set search_path = public as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
$$;

-- Is p_user_id an anonymous user? For triggers and server-side code.
create or replace function public.is_anonymous_user(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public, auth as $$
  select coalesce((select u.is_anonymous from auth.users u where u.id = p_user_id), false);
$$;

-- Full member: has a membership row AND is not an anonymous guest.
-- Same name and signature as before, so every existing policy and RPC that
-- calls it now refuses guests.
create or replace function public.is_group_member(p_group_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not public.is_anonymous_caller()
     and exists (select 1 from public.group_members
                  where group_id = p_group_id and user_id = auth.uid());
$$;

-- Any membership row, guests included. Use only where a guest is allowed.
create or replace function public.is_group_participant(p_group_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.group_members
                  where group_id = p_group_id and user_id = auth.uid());
$$;

-- Is the caller tagged in this photo? (SECURITY DEFINER: no RLS recursion.)
create or replace function public.am_i_in_photo(p_photo_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.tags
                  where photo_id = p_photo_id and user_id = auth.uid());
$$;

-- shares_group_with is used by users_select: a guest sees nobody else.
create or replace function public.shares_group_with(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not public.is_anonymous_caller()
     and exists (
       select 1
         from public.group_members a
         join public.group_members b on b.group_id = a.group_id
        where a.user_id = auth.uid() and b.user_id = p_user_id);
$$;

-- -----------------------------------------------------------------------------
-- RLS: the guest paths
-- -----------------------------------------------------------------------------
drop policy if exists groups_select on public.groups;
create policy groups_select on public.groups for select to authenticated
  using (public.is_group_participant(id));

-- A guest sees only their own membership row.
drop policy if exists gm_select on public.group_members;
create policy gm_select on public.group_members for select to authenticated
  using (public.is_group_member(group_id) or user_id = auth.uid());

-- A guest sees only the photos they are tagged in.
drop policy if exists photos_select on public.photos;
create policy photos_select on public.photos for select to authenticated
  using (
    public.is_group_member(group_id)
    or (public.is_group_participant(group_id) and public.am_i_in_photo(id))
  );

-- A guest sees only their own faces.
drop policy if exists tags_select on public.tags;
create policy tags_select on public.tags for select to authenticated
  using (public.is_group_member(group_id) or user_id = auth.uid());

-- photos_insert, event_guests, hide requests, get_group_people, assign/merge,
-- set_photo_thumb, request_face_scan ... all check is_group_member: closed
-- for guests without further changes.

-- -----------------------------------------------------------------------------
-- RPCs that would otherwise leak to guests
-- -----------------------------------------------------------------------------
-- Guests can't create groups.
create or replace function public.create_group(
  p_name text, p_description text default null, p_kind text default 'event',
  p_event_date date default null, p_location text default null)
returns public.groups language plpgsql security definer set search_path = public as $$
declare v_row public.groups;
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if public.is_anonymous_caller() then
    raise exception 'Create an account to start a group' using errcode = '42501';
  end if;
  insert into public.groups (name, description, kind, event_date, location, created_by)
  values (btrim(p_name), nullif(btrim(p_description), ''), coalesce(p_kind, 'event'),
          p_event_date, nullif(btrim(p_location), ''), auth.uid())
  returning * into v_row;
  return v_row;   -- owner membership row is added by the on_group_created trigger
end $$;

-- "Maybe you?" joins group_members directly; it would show a guest photos
-- they are not tagged in. Same body as in 20261216000000, plus the guard.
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
  if public.is_anonymous_caller() then return; end if;   -- guests: nothing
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

-- "What's new": a guest only hears about new photos of them, not the
-- group's total (that count would describe photos they can't see).
create or replace function public.my_group_activity()
returns table (group_id uuid, group_name text, new_photos int, new_photos_of_me int, latest_at timestamptz)
language sql stable security definer set search_path = public as $$
  select gm.group_id,
         g.name,
         coalesce(np.n, 0)::int,
         coalesce(nm.n, 0)::int,
         greatest(np.latest, nm.latest)
    from public.group_members gm
    join public.groups g on g.id = gm.group_id
    left join lateral (
      select count(*) as n, max(p.created_at) as latest
        from public.photos p
       where not public.is_anonymous_caller()
         and p.group_id = gm.group_id
         and p.created_at > gm.last_seen_at
         and p.uploaded_by is distinct from gm.user_id      -- my own uploads aren't news
    ) np on true
    left join lateral (
      -- Faces get recognised after the upload (background scan, someone
      -- confirming a guest), so "new of me" goes by when the tag changed.
      select count(distinct t.photo_id) as n, max(t.updated_at) as latest
        from public.tags t
        join public.photos p on p.id = t.photo_id
       where t.user_id = gm.user_id
         and t.group_id = gm.group_id
         and t.updated_at > gm.last_seen_at
         and p.uploaded_by is distinct from gm.user_id
    ) nm on true
   where gm.user_id = auth.uid()
     and (coalesce(np.n, 0) > 0 or coalesce(nm.n, 0) > 0)
   order by greatest(np.latest, nm.latest) desc nulls last
$$;

-- Invite preview before signing in: the /join page shows the event name and
-- then offers "find my photos" (anonymous) or "I have an account".
-- The token is the secret; whoever holds it could join anyway.
grant execute on function public.get_invite_preview(text) to anon;

-- -----------------------------------------------------------------------------
-- Plans: guests don't count towards the member cap
-- -----------------------------------------------------------------------------
create or replace function public.enforce_member_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_max int;
begin
  if public.is_anonymous_user(new.user_id) then return new; end if;
  select max_members into v_max from public.group_plan(new.group_id);
  if v_max is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('member_limit:' || new.group_id::text, 0));
  if (select count(*)
        from public.group_members m
        join auth.users u on u.id = m.user_id
       where m.group_id = new.group_id
         and not coalesce(u.is_anonymous, false)) >= v_max then
    raise exception 'This group is full' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- -----------------------------------------------------------------------------
-- Cleanup: guests who didn't create an account within 30 days
-- -----------------------------------------------------------------------------
-- Their faces become one "Guest N" per group again (not "unknown": the group
-- keeps seeing they were the same person), then the user is deleted. Deleting
-- auth.users cascades to public.users, user_face_embeddings, group_members,
-- photo_hide_requests and face_rejections.
create or replace function public.purge_stale_guests(p_days int default 30)
returns integer language plpgsql security definer set search_path = public, auth as $$
declare
  v_user  record;
  v_group record;
  v_guest uuid;
  v_count int := 0;
begin
  for v_user in
    select u.id from auth.users u
     where u.is_anonymous
       and u.created_at < now() - make_interval(days => greatest(p_days, 1))
  loop
    for v_group in
      select distinct t.group_id from public.tags t where t.user_id = v_user.id
    loop
      v_guest := public.new_event_guest(v_group.group_id);
      update public.tags
         set user_id = null, guest_id = v_guest, source = 'auto', match_distance = null
       where user_id = v_user.id and group_id = v_group.group_id;
    end loop;
    delete from auth.users where id = v_user.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    -- same job name = update, so re-running the migration is safe
    perform cron.schedule('faceo-purge-stale-guests', '17 3 * * *', 'select public.purge_stale_guests(30)');
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Grants
-- -----------------------------------------------------------------------------
revoke execute on function public.is_anonymous_caller()        from public, anon;
revoke execute on function public.is_anonymous_user(uuid)      from public, anon, authenticated;
revoke execute on function public.is_group_participant(uuid)   from public, anon;
revoke execute on function public.am_i_in_photo(uuid)          from public, anon;
revoke execute on function public.purge_stale_guests(int)      from public, anon, authenticated;
grant  execute on function public.is_anonymous_caller()        to authenticated;
grant  execute on function public.is_group_participant(uuid)   to authenticated;
grant  execute on function public.am_i_in_photo(uuid)          to authenticated;
