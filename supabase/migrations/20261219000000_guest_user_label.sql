-- =============================================================================
-- FaceO — members can tell which people joined as guests (no account)
--
-- A guest who skipped the name field showed up to members as an unnamed
-- "Member". public.users.is_guest mirrors auth.users.is_anonymous, so the
-- app can show "Guest (no account)" and a "No account" badge. Clients can't
-- write it (column grants allow only full_name, phone, avatar_key); triggers
-- on auth.users keep it in step, including when a guest saves an account.
-- =============================================================================

alter table public.users add column if not exists is_guest boolean not null default false;

update public.users u
   set is_guest = coalesce(au.is_anonymous, false)
  from auth.users au
 where au.id = u.id
   and u.is_guest is distinct from coalesce(au.is_anonymous, false);

-- auth.users -> public.users (same as faceo_init, plus is_guest)
create or replace function public.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.users (id, full_name, phone, is_guest)
  values (
    new.id,
    left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
                  split_part(new.email, '@', 1), ''), 100),
    nullif(left(btrim(new.raw_user_meta_data ->> 'phone'), 32), ''),
    coalesce(new.is_anonymous, false)
  )
  on conflict (id) do nothing;
  return new;
end $$;

-- A guest who saves an account (e-mail confirmed or Google linked) stops being one.
create or replace function public.sync_user_is_guest()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.users
     set is_guest = coalesce(new.is_anonymous, false)
   where id = new.id
     and is_guest is distinct from coalesce(new.is_anonymous, false);
  return new;
end $$;

drop trigger if exists on_auth_user_guest_changed on auth.users;
create trigger on_auth_user_guest_changed
  after update of is_anonymous on auth.users
  for each row execute function public.sync_user_is_guest();

revoke execute on function public.sync_user_is_guest() from public, anon, authenticated;

-- People tab: is_guest for members (return type changes => drop first).
-- Same body as 20261122000000_photo_thumbnails, plus the column.
drop function if exists public.get_group_people(uuid);
create function public.get_group_people(p_group_id uuid)
returns table (
  kind text, user_id uuid, guest_id uuid, name text, avatar_key text,
  photo_count bigint, sample_storage_key text, sample_thumb_key text, sample_box jsonb,
  is_guest boolean
)
language sql stable security invoker set search_path = public as $$
  with person_tags as (
    select case when t.user_id is not null then 'member' else 'guest' end as kind,
           t.user_id, t.guest_id, t.photo_id, t.box, t.det_score
    from public.tags t
    where t.group_id = p_group_id and (t.user_id is not null or t.guest_id is not null)
  ),
  agg as (
    select kind, user_id, guest_id, count(distinct photo_id) as photo_count,
           (array_agg(photo_id order by det_score desc nulls last))[1] as sample_photo,
           (array_agg(box      order by det_score desc nulls last))[1] as sample_box
    from person_tags
    group by kind, user_id, guest_id
  )
  select a.kind, a.user_id, a.guest_id,
         coalesce(nullif(u.full_name, ''), eg.display_name, 'Guest ' || eg.guest_number) as name,
         u.avatar_key, a.photo_count, p.storage_key, p.thumb_key, a.sample_box,
         coalesce(u.is_guest, false)
  from agg a
  left join public.users u         on u.id  = a.user_id
  left join public.event_guests eg on eg.id = a.guest_id
  left join public.photos p        on p.id  = a.sample_photo
  order by (a.kind = 'member') desc, a.photo_count desc;
$$;

revoke execute on function public.get_group_people(uuid) from public, anon;
grant  execute on function public.get_group_people(uuid) to authenticated;
