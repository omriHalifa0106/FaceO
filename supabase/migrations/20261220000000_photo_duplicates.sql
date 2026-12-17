-- =============================================================================
-- Near-duplicate photos and "best first"
--
-- The face worker computes, per photo, a 64-bit difference hash (phash) and a
-- 0..1 quality score (mostly sharpness), and stores them via
-- worker_set_photo_quality. Photos of one group whose hashes are within
-- c_max_bits bits and that were taken within c_window of each other form a
-- "similar set": the best one (highest quality) is the leader (dup_of null),
-- the others point at it (dup_of = leader). The app can then hide the rest.
--
-- Photos processed before this migration have no hash and are never grouped.
-- The worker treats a missing function as non-fatal, so either side can be
-- deployed first.
-- =============================================================================

alter table public.photos
  add column if not exists phash   bigint,
  add column if not exists quality real check (quality is null or (quality >= 0 and quality <= 1)),
  -- No FK on purpose: the delete trigger below re-points a set when its
  -- leader goes (an FK action would only null it).
  add column if not exists dup_of  uuid;

-- Candidate lookup: same group, close in time, hashed.
create index if not exists photos_group_time_hashed_idx
  on public.photos (group_id, (coalesce(taken_at, created_at))) where phash is not null;
-- Members of a set.
create index if not exists photos_dup_of_idx on public.photos (dup_of) where dup_of is not null;

-- Clients never set these: only the worker (service role) does. UPDATE is
-- already limited to taken_at by column grants; INSERT is limited here.
drop policy if exists photos_insert on public.photos;
create policy photos_insert on public.photos for insert to authenticated
  with check (uploaded_by = auth.uid() and public.is_group_member(group_id)
              and face_status = 'pending' and face_count = 0
              and phash is null and quality is null and dup_of is null);

-- Re-elect the leader of a set: best quality, then earliest upload.
create or replace function public.photo_set_elect(p_members uuid[])
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_best uuid;
begin
  if p_members is null or cardinality(p_members) = 0 then
    return;
  end if;
  select id into v_best from public.photos
   where id = any(p_members)
   order by quality desc nulls last, created_at, id
   limit 1;
  update public.photos
     set dup_of = case when id = v_best then null else v_best end
   where id = any(p_members)
     and dup_of is distinct from (case when id = v_best then null else v_best end);
end $$;

create or replace function public.worker_set_photo_quality(p_photo_id uuid, p_phash bigint, p_quality real)
returns void
language plpgsql security definer set search_path = public as $$
declare
  c_max_bits constant int := 6;               -- dHash bits that may differ
  c_window   constant interval := '5 minutes'; -- burst / re-upload window
  v_photo    public.photos%rowtype;
  v_at       timestamptz;
  v_leaders  uuid[];
  v_members  uuid[];
begin
  select * into v_photo from public.photos where id = p_photo_id;
  if not found then
    return;
  end if;
  -- One writer per group, so two burst shots processed in parallel can't
  -- each elect themselves.
  perform pg_advisory_xact_lock(hashtextextended('faceo_photo_dups:' || v_photo.group_id::text, 0));

  update public.photos
     set phash = p_phash, quality = least(1, greatest(0, p_quality))
   where id = p_photo_id;
  if p_phash is null then
    return;
  end if;
  v_at := coalesce(v_photo.taken_at, v_photo.created_at);

  -- Sets this photo touches (by leader), plus the one it was already in.
  select array_agg(distinct coalesce(p.dup_of, p.id)) into v_leaders
    from public.photos p
   where p.group_id = v_photo.group_id
     and p.id <> p_photo_id
     and p.phash is not null
     and coalesce(p.taken_at, p.created_at) between v_at - c_window and v_at + c_window
     and bit_count(int8send(p.phash # p_phash)) <= c_max_bits;
  v_leaders := coalesce(v_leaders, '{}') || coalesce(v_photo.dup_of, p_photo_id);

  -- Merge them into one set.
  select array_agg(distinct p.id) into v_members
    from public.photos p
   where p.group_id = v_photo.group_id
     and (p.id = any(v_leaders) or p.dup_of = any(v_leaders) or p.id = p_photo_id);

  perform public.photo_set_elect(v_members);
end $$;

-- Deleting a leader: elect a new one among the members that are left.
-- Statement-level AFTER trigger: a row trigger that updates other photos
-- breaks multi-row deletes (group delete cascade) with "tuple already
-- modified by an operation triggered by the current command".
create or replace function public.photos_reelect_after_delete()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  for r in
    select distinct p.dup_of as leader
      from public.photos p join gone on gone.id = p.dup_of
  loop
    perform public.photo_set_elect(array(select id from public.photos where dup_of = r.leader));
  end loop;
  return null;
end $$;

drop trigger if exists photos_reelect_after_delete on public.photos;
create trigger photos_reelect_after_delete
  after delete on public.photos
  referencing old table as gone
  for each statement execute function public.photos_reelect_after_delete();

revoke execute on function public.photo_set_elect(uuid[])                          from public, anon, authenticated;
revoke execute on function public.worker_set_photo_quality(uuid, bigint, real)     from public, anon, authenticated;
revoke execute on function public.photos_reelect_after_delete()                    from public, anon, authenticated;
grant  execute on function public.worker_set_photo_quality(uuid, bigint, real)     to service_role;
