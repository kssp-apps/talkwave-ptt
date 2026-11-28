-- Require a real signed-in account for host controls and private Realtime access.
-- This prevents legacy anonymous Supabase sessions from retaining room privileges.

create or replace function public.set_room_lock(p_topic text, p_locked boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform public.require_account();
  update public.rooms set locked = p_locked, updated_at = now()
    where topic = p_topic and host = auth.uid();
  if not found then raise exception 'not_host'; end if;
  return p_locked;
end $$;

create or replace function public.remove_member(p_topic text, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_account();
  if not exists (select 1 from public.rooms where topic = p_topic and host = auth.uid()) then
    raise exception 'not_host';
  end if;
  if p_user = auth.uid() then raise exception 'cannot_remove_self'; end if;
  insert into public.room_members (topic, user_id, banned) values (p_topic, p_user, true)
    on conflict (topic, user_id) do update set banned = true;
end $$;

create or replace function public.is_room_member(p_topic text)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_account();
  return exists (
    select 1 from public.room_members m
    where m.topic = p_topic and m.user_id = auth.uid() and not m.banned
  );
end $$;

revoke all on function public.set_room_lock(text, boolean), public.remove_member(text, uuid), public.is_room_member(text)
  from public, anon;
grant execute on function public.set_room_lock(text, boolean), public.remove_member(text, uuid), public.is_room_member(text)
  to authenticated;
revoke all on function public.require_account() from public, anon;
grant execute on function public.require_account() to authenticated;

-- Issue Cloudflare TURN credentials no more than once per account per minute.
create table if not exists public.turn_credential_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_issued_at timestamptz not null
);
alter table public.turn_credential_limits enable row level security;
revoke all on public.turn_credential_limits from public, anon, authenticated;

create or replace function public.claim_turn_credential_slot()
returns boolean language plpgsql security definer set search_path = public as $$
declare
  uid uuid := public.require_account();
  granted uuid;
begin
  insert into public.turn_credential_limits (user_id, last_issued_at)
    values (uid, now())
    on conflict (user_id) do update set last_issued_at = now()
      where turn_credential_limits.last_issued_at < now() - interval '1 minute'
    returning user_id into granted;
  return granted is not null;
end $$;
revoke all on function public.claim_turn_credential_slot() from public, anon;
grant execute on function public.claim_turn_credential_slot() to authenticated;
