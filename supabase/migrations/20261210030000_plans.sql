-- =============================================================================
-- FaceO — plans (groundwork for paid "event passes")
--
-- Every group has a plan. A plan can cap photos and members, and says how long
-- storage is kept after the event. Nothing is limited today: the only plan,
-- 'free', has no caps (NULL = unlimited). Selling a one-off pass later means
-- adding a row here and setting groups.plan_id / plan_expires_at from a
-- trusted server (payment webhook with the service role), never the client.
--
-- Enforcement is in the database (triggers), so no client can skip it:
--   * photos insert        -> photo cap
--   * group_members insert -> member cap (covers join_group_by_token)
--   * groups insert/update -> clients can't pick or change a plan
-- Storage retention is data only for now: deleting expired photos (DB rows +
-- R2 objects) needs a scheduled job, which is a separate step.
-- =============================================================================

create table if not exists public.plans (
  id             text primary key check (id ~ '^[a-z0-9_]{1,40}$'),
  name           text not null,
  max_photos     int  check (max_photos  is null or max_photos  > 0),
  max_members    int  check (max_members is null or max_members > 0),
  -- days photos are kept after the event date (or group creation); null = forever
  retention_days int  check (retention_days is null or retention_days > 0),
  sort_order     int  not null default 0,
  created_at     timestamptz not null default now()
);

insert into public.plans (id, name, sort_order)
values ('free', 'Free', 0)
on conflict (id) do nothing;

alter table public.plans enable row level security;
-- Plan catalogue is public information for signed-in users (to show limits/upsell).
drop policy if exists plans_select on public.plans;
create policy plans_select on public.plans for select to authenticated using (true);
-- No insert/update/delete policies: managed by the service role / migrations only.
revoke insert, update, delete on public.plans from anon, authenticated;

alter table public.groups
  add column if not exists plan_id text not null default 'free' references public.plans(id),
  -- a pass ends here and the group falls back to 'free' limits; null = no end
  add column if not exists plan_expires_at timestamptz;
create index if not exists groups_plan_idx on public.groups (plan_id) where plan_id <> 'free';

-- -----------------------------------------------------------------------------
-- Effective limits of a group (an expired pass counts as 'free')
-- -----------------------------------------------------------------------------
create or replace function public.group_plan(p_group_id uuid)
returns public.plans language sql stable security definer set search_path = public as $$
  select pl.*
    from public.groups g
    join public.plans pl
      on pl.id = case when g.plan_expires_at is not null and g.plan_expires_at <= now()
                      then 'free' else g.plan_id end
   where g.id = p_group_id
$$;

-- For the group's settings page: plan, limits and current usage.
create or replace function public.group_plan_usage(p_group_id uuid)
returns table (
  plan_id text, plan_name text, max_photos int, max_members int,
  retention_days int, plan_expires_at timestamptz,
  photo_count int, member_count int, storage_until date)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_group_member(p_group_id) then
    raise exception 'Group not found' using errcode = 'P0002';
  end if;
  return query
    select pl.id, pl.name, pl.max_photos, pl.max_members, pl.retention_days, g.plan_expires_at,
           (select count(*)::int from public.photos p where p.group_id = g.id),
           (select count(*)::int from public.group_members m where m.group_id = g.id),
           case when pl.retention_days is null then null
                else coalesce(g.event_date, g.created_at::date) + pl.retention_days end
      from public.groups g
      cross join lateral public.group_plan(g.id) pl
     where g.id = p_group_id;
end $$;

-- -----------------------------------------------------------------------------
-- Enforcement
-- -----------------------------------------------------------------------------
create or replace function public.enforce_photo_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_max int;
begin
  select max_photos into v_max from public.group_plan(new.group_id);
  if v_max is null then return new; end if;
  -- serialise concurrent uploads to the same group so the count is exact
  perform pg_advisory_xact_lock(hashtextextended('photo_limit:' || new.group_id::text, 0));
  if (select count(*) from public.photos where group_id = new.group_id) >= v_max then
    raise exception 'This group has reached its photo limit' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists photos_enforce_limit on public.photos;
create trigger photos_enforce_limit
  before insert on public.photos
  for each row execute function public.enforce_photo_limit();

create or replace function public.enforce_member_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_max int;
begin
  select max_members into v_max from public.group_plan(new.group_id);
  if v_max is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('member_limit:' || new.group_id::text, 0));
  if (select count(*) from public.group_members where group_id = new.group_id) >= v_max then
    raise exception 'This group is full' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists group_members_enforce_limit on public.group_members;
create trigger group_members_enforce_limit
  before insert on public.group_members
  for each row execute function public.enforce_member_limit();

-- Group admins may edit their group (groups_update policy), but never its plan.
-- First line of defence: clients only hold column-level UPDATE on name,
-- description, kind, event_date, location (faceo_init), and no INSERT. This
-- trigger is the second line, in case those grants are ever widened.
-- current_user is the API role for client requests; SECURITY DEFINER functions,
-- the service role and migrations run as other roles and may change it.
create or replace function public.protect_group_plan()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      if new.plan_id <> 'free' or new.plan_expires_at is not null then
        raise exception 'Plans can only be changed by FaceO' using errcode = '42501';
      end if;
    elsif new.plan_id is distinct from old.plan_id
       or new.plan_expires_at is distinct from old.plan_expires_at then
      raise exception 'Plans can only be changed by FaceO' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists groups_protect_plan on public.groups;
create trigger groups_protect_plan
  before insert or update on public.groups
  for each row execute function public.protect_group_plan();

-- Internal helpers stay internal; the usage view is for members.
revoke execute on function public.group_plan(uuid)          from public, anon, authenticated;
revoke execute on function public.enforce_photo_limit()     from public, anon, authenticated;
revoke execute on function public.enforce_member_limit()    from public, anon, authenticated;
revoke execute on function public.protect_group_plan()      from public, anon, authenticated;
revoke execute on function public.group_plan_usage(uuid)    from public, anon;
grant  execute on function public.group_plan_usage(uuid)    to authenticated;
