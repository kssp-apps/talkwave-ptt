-- Account channel list: the same channels on every device signed in to one account.
-- One row per channel; a removal is kept as deleted = true so other devices remove it too.
-- Only the owning account can read or write its rows. Member keys are never stored here.

create table if not exists public.account_channels (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  code text not null check (length(code) between 4 and 64),
  name text not null default '' check (length(name) <= 64),
  my_name text not null default '' check (length(my_name) <= 64),
  position integer not null default 0,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, code)
);

alter table public.account_channels enable row level security;

drop policy if exists account_channels_own on public.account_channels;
create policy account_channels_own on public.account_channels
  for all to authenticated
  using (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (user_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);

revoke all on public.account_channels from anon;
grant select, insert, update on public.account_channels to authenticated;

-- The server sets the time, so devices with wrong clocks still agree on what is newest.
create or replace function public.account_channels_touch()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists account_channels_touch on public.account_channels;
create trigger account_channels_touch before insert or update on public.account_channels
  for each row execute function public.account_channels_touch();

-- Other devices hear about changes at once (realtime still applies the policy above).
do $$ begin
  alter publication supabase_realtime add table public.account_channels;
exception when duplicate_object then null; when undefined_object then null; end $$;
