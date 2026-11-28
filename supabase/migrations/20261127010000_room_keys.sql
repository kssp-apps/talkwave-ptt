-- Member keys: each device keeps a random secret per channel (saved in the backup file).
-- The server stores only its SHA-256, so after a reinstall the restored key re-binds the
-- new anonymous user to the old membership and, for the creator, to host rights.

alter table public.rooms add column if not exists host_key_hash text;
alter table public.room_members add column if not exists key_hash text;
create unique index if not exists room_members_key on public.room_members (topic, key_hash) where key_hash is not null;

drop function if exists public.join_room(text);

create or replace function public.join_room(p_topic text, p_key text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  kh text := case when p_key is null or length(p_key) < 16 then null else encode(extensions.digest(p_key, 'sha256'), 'hex') end;
  r public.rooms;
  m public.room_members;
begin
  if uid is null then raise exception 'not_signed_in'; end if;
  insert into public.rooms (topic, host, host_key_hash) values (p_topic, uid, kh) on conflict (topic) do nothing;
  select * into r from public.rooms where topic = p_topic for update;

  -- The creator's key reclaims host rights on a new install.
  if kh is not null and r.host_key_hash = kh and r.host <> uid then
    update public.rooms set host = uid, updated_at = now() where topic = p_topic returning * into r;
  elsif r.host = uid and r.host_key_hash is null and kh is not null then
    update public.rooms set host_key_hash = kh where topic = p_topic returning * into r;
  end if;

  if kh is not null then
    select * into m from public.room_members where topic = p_topic and key_hash = kh;
  end if;
  if m.topic is null then
    select * into m from public.room_members where topic = p_topic and user_id = uid;
  end if;

  if m.banned then raise exception 'removed'; end if;
  if r.locked and m.topic is null and r.host <> uid then raise exception 'locked'; end if;

  if m.topic is null then
    insert into public.room_members (topic, user_id, key_hash) values (p_topic, uid, kh)
      on conflict (topic, user_id) do update set key_hash = coalesce(excluded.key_hash, room_members.key_hash);
  elsif m.user_id <> uid or (kh is not null and m.key_hash is distinct from kh) then
    delete from public.room_members where topic = p_topic and user_id = uid and (key_hash is distinct from m.key_hash);
    update public.room_members set user_id = uid, key_hash = coalesce(kh, key_hash)
      where topic = p_topic and user_id = m.user_id;
  end if;

  return json_build_object(
    'host', r.host, 'locked', r.locked,
    'banned', coalesce((select json_agg(user_id) from public.room_members where topic = p_topic and banned), '[]'::json));
end $$;

revoke all on function public.join_room(text, text) from public, anon;
grant execute on function public.join_room(text, text) to authenticated;
