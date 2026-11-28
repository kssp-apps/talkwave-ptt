-- Server-enforced channel lock for Talkwave-PTT.
-- Devices sign in anonymously (Auth > Sign In / Providers > Allow anonymous sign-ins).
-- Voice rooms are private Realtime channels; joining requires a row in room_members,
-- which only join_room() can create, and join_room() refuses new members while a room is locked.

create table if not exists public.rooms (
  topic text primary key check (topic ~ '^talkwave:[A-Za-z0-9-]{6,64}$'),
  host uuid not null,
  locked boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.room_members (
  topic text not null references public.rooms(topic) on delete cascade,
  user_id uuid not null,
  banned boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (topic, user_id)
);

alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
-- No table policies: clients only use the functions below.
revoke all on public.rooms, public.room_members from anon, authenticated;

create or replace function public.join_room(p_topic text)
returns json language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r public.rooms;
  m public.room_members;
begin
  if uid is null then raise exception 'not_signed_in'; end if;
  insert into public.rooms (topic, host) values (p_topic, uid) on conflict (topic) do nothing;
  select * into r from public.rooms where topic = p_topic;
  select * into m from public.room_members where topic = p_topic and user_id = uid;
  if m.banned then raise exception 'removed'; end if;
  if r.locked and m.user_id is null and r.host <> uid then raise exception 'locked'; end if;
  insert into public.room_members (topic, user_id) values (p_topic, uid) on conflict do nothing;
  return json_build_object('host', r.host, 'locked', r.locked);
end $$;

create or replace function public.set_room_lock(p_topic text, p_locked boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.rooms set locked = p_locked, updated_at = now() where topic = p_topic and host = auth.uid();
  if not found then raise exception 'not_host'; end if;
  return p_locked;
end $$;

create or replace function public.remove_member(p_topic text, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.rooms where topic = p_topic and host = auth.uid()) then raise exception 'not_host'; end if;
  if p_user = auth.uid() then raise exception 'cannot_remove_self'; end if;
  insert into public.room_members (topic, user_id, banned) values (p_topic, p_user, true)
    on conflict (topic, user_id) do update set banned = true;
end $$;

revoke all on function public.join_room(text), public.set_room_lock(text, boolean), public.remove_member(text, uuid) from public, anon;
grant execute on function public.join_room(text), public.set_room_lock(text, boolean), public.remove_member(text, uuid) to authenticated;

-- Realtime authorization for private channels.
create or replace function public.is_room_member(p_topic text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.room_members m where m.topic = p_topic and m.user_id = auth.uid() and not m.banned);
$$;
revoke all on function public.is_room_member(text) from public, anon;
grant execute on function public.is_room_member(text) to authenticated;

drop policy if exists "talkwave members receive" on realtime.messages;
create policy "talkwave members receive" on realtime.messages for select to authenticated
  using (public.is_room_member(realtime.topic()));
drop policy if exists "talkwave members send" on realtime.messages;
create policy "talkwave members send" on realtime.messages for insert to authenticated
  with check (public.is_room_member(realtime.topic()));
