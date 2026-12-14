create or replace function public.is_hr_admin_limited()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select auth.uid() is not null and exists (
    select 1
    from public.user_roles r
    where r.user_id = auth.uid()
      and r.role = 'hr_admin_limited'
  );
$function$;

revoke all on function public.is_hr_admin_limited() from public, anon;
grant execute on function public.is_hr_admin_limited() to authenticated;

create function hrms_private.prevent_limited_admin_org_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if public.is_hr_admin_limited() then
    raise exception 'This HR administrator can view but cannot change the organisation chart.'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$function$;

revoke all on function hrms_private.prevent_limited_admin_org_changes() from public, anon, authenticated;

create trigger restricted_hr_admin_org_departments
before insert or update or delete on public.organisation_departments
for each row execute function hrms_private.prevent_limited_admin_org_changes();

create trigger restricted_hr_admin_sub_departments
before insert or update or delete on public.departments
for each row execute function hrms_private.prevent_limited_admin_org_changes();

create trigger restricted_hr_admin_designations
before insert or update or delete on public.designations
for each row execute function hrms_private.prevent_limited_admin_org_changes();

create trigger restricted_hr_admin_approved_designations
before insert or update or delete on public.approved_designations
for each row execute function hrms_private.prevent_limited_admin_org_changes();

create trigger restricted_hr_admin_positions
before insert or update or delete on public.position_records
for each row execute function hrms_private.prevent_limited_admin_org_changes();

create function hrms_private.prevent_limited_admin_employee_position_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if not public.is_hr_admin_limited() then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.position_id is not null
      or new.designation_id is not null
      or new.department_id is not null
      or new.reports_to_text is not null
      or new.legacy_designation_text is not null
      or new.legacy_department_text is not null then
      raise exception 'This HR administrator cannot assign or change an employee position or reporting line.'
        using errcode = '42501';
    end if;
  elsif tg_op = 'DELETE' then
    raise exception 'This HR administrator cannot delete employee records.'
      using errcode = '42501';
  elsif new.position_id is distinct from old.position_id
      or new.designation_id is distinct from old.designation_id
      or new.department_id is distinct from old.department_id
      or new.reports_to_text is distinct from old.reports_to_text
      or new.legacy_designation_text is distinct from old.legacy_designation_text
      or new.legacy_department_text is distinct from old.legacy_department_text then
    raise exception 'This HR administrator cannot assign or change an employee position or reporting line.'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

revoke all on function hrms_private.prevent_limited_admin_employee_position_changes() from public, anon, authenticated;

create trigger restricted_hr_admin_employee_position_changes
before insert or update or delete on public.employee_records
for each row execute function hrms_private.prevent_limited_admin_employee_position_changes();
