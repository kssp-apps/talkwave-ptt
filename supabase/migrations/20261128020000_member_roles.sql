-- Channel roles for Talkwave-PTT.
--   host      : created the channel (rooms.host); can do everything below and set roles.
--   cohost    : can lock/unlock, remove, mute and name members (not the host or other co-hosts).
--   member    : talks and listens (default).
--   listener  : listen-only; their app does not transmit and other apps ignore their voice.
-- muted      : a member the host or a co-host silenced; same effect as listener until unmuted.
-- team_name  : a display name the host or a co-host sets for everyone in the channel.
-- Voice is peer to peer, so listen-only and mute are applied by every member's app from this roster;
-- the roster itself can only be changed through the functions below.

alter table public.room_members
  add column if not exists role text not null default 'member' check (role in ('member', 'cohost', 'listener')),
  add column if not exists muted boolean not null default false,
  add column if not exists team_name text check (team_name is null or char_length(team_name) between 1 and 24);

-- Host, or a co-host who is still a member.
create or replace function public.room_manager_level(p_topic text)
returns int language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.rooms r where r.topic = p_topic and r.host = auth.uid()) then 2
    when exists (select 1 from public.room_members m where m.topic = p_topic and m.user_id = auth.uid() and m.role = 'cohost' and not m.banned) then 1
    else 0 end;
$$;

-- Target must be an ordinary member (or listener) unless the caller is the host.
create or replace function public.require_manageable(p_topic text, p_user uuid)
returns void language plpgsql stable security definer set search_path = public as $$
declare
  lvl int := public.room_manager_level(p_topic);
begin
  perform public.require_account();
  if lvl = 0 then raise exception 'not_host'; end if;
  if p_user = auth.uid() then raise exception 'cannot_change_self'; end if;
  if exists (select 1 from public.rooms where topic = p_topic and host = p_user) then raise exception 'not_host'; end if;
  if lvl = 1 and exists (select 1 from public.room_members where topic = p_topic and user_id = p_user and role = 'cohost') then
    raise exception 'not_host';
  end if;
  if not exists (select 1 from public.room_members where topic = p_topic and user_id = p_user and not banned) then
    raise exception 'not_member';
  end if;
end $$;

create or replace function public.set_member_role(p_topic text, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_account();
  if public.room_manager_level(p_topic) <> 2 then raise exception 'not_host'; end if;
  if p_role not in ('member', 'cohost', 'listener') then raise exception 'bad_role'; end if;
  perform public.require_manageable(p_topic, p_user);
  update public.room_members set role = p_role where topic = p_topic and user_id = p_user;
end $$;

create or replace function public.set_member_muted(p_topic text, p_user uuid, p_muted boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_manageable(p_topic, p_user);
  update public.room_members set muted = coalesce(p_muted, false) where topic = p_topic and user_id = p_user;
end $$;

create or replace function public.set_team_name(p_topic text, p_user uuid, p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare
  clean text := nullif(btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g')), '');
begin
  perform public.require_account();
  if public.room_manager_level(p_topic) = 0 then raise exception 'not_host'; end if;
  if not exists (select 1 from public.room_members where topic = p_topic and user_id = p_user and not banned) then
    raise exception 'not_member';
  end if;
  if char_length(clean) > 24 then clean := left(clean, 24); end if;
  update public.room_members set team_name = clean where topic = p_topic and user_id = p_user;
end $$;

-- Co-hosts can lock and remove too.
create or replace function public.set_room_lock(p_topic text, p_locked boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform public.require_account();
  if public.room_manager_level(p_topic) = 0 then raise exception 'not_host'; end if;
  update public.rooms set locked = p_locked, updated_at = now() where topic = p_topic;
  return p_locked;
end $$;

create or replace function public.remove_member(p_topic text, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_user = auth.uid() then raise exception 'cannot_remove_self'; end if;
  perform public.require_manageable(p_topic, p_user);
  update public.room_members set banned = true where topic = p_topic and user_id = p_user;
end $$;

-- Roles, mutes and team names of everyone in the channel. Members only.
create or replace function public.room_roster(p_topic text)
returns json language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_account();
  if not public.is_room_member(p_topic) then raise exception 'not_member'; end if;
  return json_build_object(
    'host', (select host from public.rooms where topic = p_topic),
    'locked', (select locked from public.rooms where topic = p_topic),
    'members', coalesce((select json_agg(json_build_object('id', user_id, 'role', role, 'muted', muted, 'team_name', team_name))
      from public.room_members where topic = p_topic and not banned), '[]'::json),
    'banned', coalesce((select json_agg(user_id) from public.room_members where topic = p_topic and banned), '[]'::json));
end $$;

revoke all on function public.room_manager_level(text), public.require_manageable(text, uuid),
  public.set_member_role(text, uuid, text), public.set_member_muted(text, uuid, boolean),
  public.set_team_name(text, uuid, text), public.room_roster(text) from public, anon;
grant execute on function public.set_member_role(text, uuid, text), public.set_member_muted(text, uuid, boolean),
  public.set_team_name(text, uuid, text), public.room_roster(text), public.set_room_lock(text, boolean),
  public.remove_member(text, uuid) to authenticated;
