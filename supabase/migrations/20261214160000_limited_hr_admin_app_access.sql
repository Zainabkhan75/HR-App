-- Treat the restricted HR admin as an HR administrator for ordinary HR workflows.
-- Organisation structure and employee position assignment remain blocked by the
-- guards installed in restricted_hr_admin_org_scope.
create or replace function public.is_hr_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.user_roles r
    where r.user_id = auth.uid()
      and r.role in ('hr_admin', 'hr_admin_limited')
  );
$$;

-- Several existing RPCs check the role directly instead of calling
-- is_hr_admin(). Extend those HR access checks consistently, including checks
-- which protect admin accounts from employee credential reset workflows.
do $$
declare
  fn record;
  updated_definition text;
begin
  for fn in
    select p.oid, n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args,
           pg_get_functiondef(p.oid) as definition
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'hrms_private')
      and pg_get_functiondef(p.oid) ~* 'role\s*=\s*''hr_admin'''
  loop
    updated_definition := regexp_replace(
      fn.definition,
      'role\s*=\s*''hr_admin''',
      'role in (''hr_admin'',''hr_admin_limited'')',
      'gi'
    );
    -- Drop the obsolete fixed first-login password from legacy provisioning RPCs.
    updated_definition := regexp_replace(
      updated_definition,
      ',''initial_password'',''[^'']*''',
      '',
      'g'
    );
    execute updated_definition;
  end loop;
end;
$$;
