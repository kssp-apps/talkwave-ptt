-- Google sign-in is required; users can delete their own account from the app (Play policy).
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, auth as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not_signed_in'; end if;
  delete from public.rooms where host = uid;
  delete from public.room_members where user_id = uid;
  delete from auth.users where id = uid;
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Only signed-in Google users (not anonymous sessions) may join or manage channels.
create or replace function public.require_account() returns uuid language plpgsql stable as $$
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then raise exception 'sign_in_required'; end if;
  return auth.uid();
end $$;

create or replace function public.join_room(p_topic text, p_key text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  kh text := case when p_key is null or length(p_key) < 16 then null else encode(extensions.digest(p_key, 'sha256'), 'hex') end;
  r public.rooms;
  m public.room_members;
begin
  perform public.require_account();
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
