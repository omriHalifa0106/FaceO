-- =============================================================================
-- FaceO — guests see every photo of the events they joined
--
-- Changes 20261217000000_guest_access: a guest (anonymous sign-in from an
-- invite) now sees ALL photos of their groups, not only the ones they are
-- tagged in. Everything else stays closed to guests:
--   * no uploads, group creation, members list, people tab, invite, settings
--   * other people's faces/names stay hidden (tags_select: own tags only;
--     users_select: only themselves; event_guests: none)
--   * "Maybe you?" stays empty (confirming needs assign_tag, members only)
-- =============================================================================

-- Photos: any participant of the group, guests included.
drop policy if exists photos_select on public.photos;
create policy photos_select on public.photos for select to authenticated
  using (public.is_group_participant(group_id));

-- No longer used by any policy.
revoke execute on function public.am_i_in_photo(uuid) from authenticated;
drop function if exists public.am_i_in_photo(uuid);

-- "What's new": guests now see the group's photos, so they get the group's
-- new-photo count too (same body as 20261210020000_group_activity).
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
