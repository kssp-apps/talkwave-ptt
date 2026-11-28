-- Local development only (supabase start / supabase db reset). Never runs on the live project.
-- Test sign-in for the emulator: tester@talkwave.test / the password below.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new)
values ('00000000-0000-0000-0000-000000000000', '11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated',
  'tester@talkwave.test', crypt('tw-local-14819e733bc6', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}', '{"name":"Tester"}', now(), now(), '', '', '', '')
on conflict (id) do nothing;

insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at, last_sign_in_at)
values (gen_random_uuid(), '11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'email',
  '{"sub":"11111111-1111-4111-8111-111111111111","email":"tester@talkwave.test","email_verified":true}', now(), now(), now())
on conflict do nothing;
