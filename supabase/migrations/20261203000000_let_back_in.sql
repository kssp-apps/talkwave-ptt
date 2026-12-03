-- Let a removed member back in (Talkwave-PTT 2.1.7).
-- Removal used to be permanent. The host or a co-host can now list who was removed from a channel and let
-- them back in: their row stays, banned is cleared, and they can join again with the same code (even while
-- the channel is locked, since they are a known member). They come back as an ordinary, unmuted member.

alter table public.room_members
  add column if not exists removed_at timestamptz,
  add column if not exists removed_name text check (removed_name is null or char_length(removed_name) <= 32);

-- Remove now also keeps the name the host saw and when, for the removed list.
-- (The old two-argument version is replaced; callers that send only p_topic and p_user still work.)
drop function if exists public.remove_member(text, uuid);
create or replace function public.remove_member(p_topic text, p_user uuid, p_name text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  clean text := nullif(btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g')), '');
begin
  if p_user = auth.uid() then raise exception 'cannot_remove_self'; end if;
  perform public.require_manageable(p_topic, p_user);
  update public.room_members
    set banned = true, removed_at = now(), removed_name = left(clean, 32)
    where topic = p_topic and user_id = p_user;
end $$;

-- Who was removed from this channel: host and co-hosts only.
create or replace function public.removed_members(p_topic text)
returns json language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_account();
  if public.room_manager_level(p_topic) = 0 then raise exception 'not_host'; end if;
  return coalesce((
    select json_agg(json_build_object(
      'id', m.user_id,
      'name', coalesce(m.removed_name, u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', 'Member'),
      'at', m.removed_at) order by m.removed_at desc nulls last)
    from public.room_members m left join auth.users u on u.id = m.user_id
    where m.topic = p_topic and m.banned), '[]'::json);
end $$;

-- Let a removed member back in: host and co-hosts only.
create or replace function public.let_back_in(p_topic text, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_account();
  if public.room_manager_level(p_topic) = 0 then raise exception 'not_host'; end if;
  if not exists (select 1 from public.room_members where topic = p_topic and user_id = p_user and banned) then
    raise exception 'not_removed';
  end if;
  update public.room_members
    set banned = false, removed_at = null, removed_name = null, role = 'member', muted = false
    where topic = p_topic and user_id = p_user;
end $$;

revoke all on function public.remove_member(text, uuid, text), public.removed_members(text),
  public.let_back_in(text, uuid) from public, anon;
grant execute on function public.remove_member(text, uuid, text), public.removed_members(text),
  public.let_back_in(text, uuid) to authenticated;
