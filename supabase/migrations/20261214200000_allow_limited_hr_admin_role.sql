alter table public.user_roles
  drop constraint user_roles_role_check,
  add constraint user_roles_role_check
    check (role = any (array['hr_admin', 'hr_admin_limited', 'manager', 'employee']::text[]));
