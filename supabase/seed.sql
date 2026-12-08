-- Local development seed: an empty system with one place and one administrator.
-- Everything else (DCCs, facilities, items, users) is entered in the Admin screens.
-- Bootstrap admin: admin@local.test / ChangeMe123!  -- change the password after the first sign-in.

-- ---------- the region (top of the place tree; the administrator belongs to it) ----------
insert into public.locations (name, level) values ('Banadir Region', 'REGION');

-- ---------- bootstrap administrator (creates the real users from Admin > Users) ----------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-a000-000000000001', 'authenticated', 'authenticated',
        'admin@local.test', extensions.crypt('ChangeMe123!', extensions.gen_salt('bf')), now(),
        '{"provider": "email", "providers": ["email"]}'::jsonb, '{"full_name": "Administrator"}'::jsonb, now(), now(),
        '', '', '', '');

insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
values (gen_random_uuid(), '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001',
        jsonb_build_object('sub', '00000000-0000-4000-a000-000000000001', 'email', 'admin@local.test', 'email_verified', true),
        'email', now(), now(), now());

insert into public.profiles (id, email, full_name, role, location_id, is_active)
values ('00000000-0000-4000-a000-000000000001', 'admin@local.test', 'Administrator', 'ADMIN',
        (select id from public.locations where level = 'REGION'), true);
