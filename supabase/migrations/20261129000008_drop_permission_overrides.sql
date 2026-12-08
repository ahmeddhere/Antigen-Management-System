-- Drop per-person permission changes: what a person can do now comes only from their role.

-- role decides, nothing else
create or replace function app.has_perm(p_code text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select p_code = any (app.role_perms(p.role))
     from public.profiles p where p.id = auth.uid() and p.is_active),
    false)
$$;

-- profile update without the overrides argument
drop function if exists public.rpc_profile_update(uuid, text, text, public.user_role, bigint, jsonb, boolean);

create function public.rpc_profile_update(
  p_id uuid, p_full_name text, p_phone text, p_role public.user_role, p_location_id bigint,
  p_is_active boolean default true)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.profiles;
begin
  select * into v_old from public.profiles where id = p_id for update;
  if v_old.id is null then perform app.err('NOT_FOUND', 'user'); end if;
  if p_id = v_me.id and (not coalesce(p_is_active, true) or p_role <> 'ADMIN') then
    perform app.err('SELF_LOCKOUT', 'You cannot remove your own administrator access');
  end if;
  if coalesce(trim(p_full_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;

  -- the profiles trigger raises ROLE_LOCATION_MISMATCH when role and place level disagree
  update public.profiles
  set full_name = trim(p_full_name), phone = nullif(trim(p_phone), ''), role = p_role, location_id = p_location_id,
      is_active = coalesce(p_is_active, true)
  where id = p_id;
  perform app.audit('user.update', 'profiles', v_old.email, to_jsonb(v_old),
    jsonb_build_object('role', p_role, 'location_id', p_location_id, 'is_active', p_is_active));
end $$;

revoke execute on function public.rpc_profile_update(uuid, text, text, public.user_role, bigint, boolean) from public, anon;
grant execute on function public.rpc_profile_update(uuid, text, text, public.user_role, bigint, boolean) to authenticated;

alter table public.profiles drop column if exists permission_overrides;
