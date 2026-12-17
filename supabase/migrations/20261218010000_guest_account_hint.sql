-- =============================================================================
-- FaceO — "looks like you already have an account" hint for guests
--
-- Someone with an account who opens an invite as a guest (other device, not
-- signed in) finds no photos of themselves: the matcher never takes faces
-- away from a member. This tells the guest, as a plain yes/no, that their
-- face looks like faces already tagged on a member WITH an account in the
-- group, so the app can suggest signing in.
--
-- Deliberately minimal: no name, no user id, no photo, no count. It does
-- reveal "someone with an account in this group looks like you", which is
-- the accepted trade-off. Members always get false (they never need it).
-- =============================================================================
create or replace function public.guest_looks_like_member(p_group_id uuid default null)
returns boolean language plpgsql stable security definer set search_path = public, extensions as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_anonymous_caller() then return false; end if;
  if p_group_id is not null and not public.is_group_participant(p_group_id) then return false; end if;

  return exists (
    with refs as materialized (
      select r.embedding from public.face_references_v2(v_uid) r
    )
    select 1
      from public.group_members gm
      join public.tags t            on t.group_id = gm.group_id
                                   and t.user_id is not null and t.user_id <> v_uid
      join auth.users u             on u.id = t.user_id and not coalesce(u.is_anonymous, false)
      join public.tag_embeddings te on te.tag_id = t.id and te.embedding_v2 is not null
     where gm.user_id = v_uid
       and (p_group_id is null or gm.group_id = p_group_id)
       and exists (select 1 from refs r
                    where te.embedding_v2 <=> r.embedding < public.face_match_threshold_v2())
  );
end $$;

revoke execute on function public.guest_looks_like_member(uuid) from public, anon;
grant  execute on function public.guest_looks_like_member(uuid) to authenticated;
