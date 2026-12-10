-- =============================================================================
-- FaceO — "what's new" counters (in-app notifications)
--
-- After a trip or a party photos arrive in waves. Each member gets:
--   * new photos in each group since they last opened it (others' uploads)
--   * how many of those new / newly recognised photos are of them
-- Opening a group marks it seen. No push, no e-mail: the app polls this.
-- =============================================================================

-- When the member last opened the group's photos. Existing memberships start
-- "now" so nobody gets a flood of everything that was already there.
alter table public.group_members
  add column if not exists last_seen_at timestamptz not null default now();

-- Photos of a group in upload order: already covered by photos_group_created_idx.
-- "Recognised as me since": tags by user, newest first.
create index if not exists tags_user_updated_idx
  on public.tags (user_id, updated_at desc) where user_id is not null;

create or replace function public.mark_group_seen(p_group_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  update public.group_members
     set last_seen_at = now()
   where group_id = p_group_id and user_id = auth.uid();
end $$;

-- One row per group of the caller that has something new.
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
       where p.group_id = gm.group_id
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

revoke execute on function public.mark_group_seen(uuid) from public, anon;
grant  execute on function public.mark_group_seen(uuid) to authenticated;
revoke execute on function public.my_group_activity()   from public, anon;
grant  execute on function public.my_group_activity()   to authenticated;
