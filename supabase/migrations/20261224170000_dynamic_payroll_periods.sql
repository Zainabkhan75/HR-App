-- Consolidate the legacy September records without replacing existing payroll.
alter table public.monthly_payroll
  drop constraint if exists monthly_payroll_payroll_month_check;
alter table public.monthly_payroll
  add constraint monthly_payroll_month_first_day check (extract(day from payroll_month) = 1);

do $$
begin
  if exists (
    select 1 from public.employee_details d
    join public.monthly_payroll p on p.employee_id = d.employee_id and p.payroll_month = date '2026-09-01'
    where d.payroll_sep_2026 is not null and d.payroll_sep_2026 <> '{}'::jsonb
      and p.fields is distinct from d.payroll_sep_2026
  ) then
    raise exception 'September payroll conflicts with legacy records; reconcile before migration';
  end if;
  insert into public.monthly_payroll(employee_id,payroll_month,fields)
    select employee_id,date '2026-09-01',payroll_sep_2026
    from public.employee_details
    where payroll_sep_2026 is not null and payroll_sep_2026 <> '{}'::jsonb
    on conflict (employee_id,payroll_month) do nothing;
end;
$$;

-- Return dates only. Individual payslip data remains subject to its own RLS policy.
create or replace function public.published_payroll_months()
returns table(payroll_month date)
language sql stable security definer set search_path = '' as $$
  select distinct p.payroll_month from public.monthly_payroll p
  where p.published_at is not null and (
    hrms_private.monthly_payslip_employee_id() is not null
    or exists (select 1 from public.user_roles r where r.user_id = (select auth.uid())
      and r.role in ('hr_admin','hr_admin_limited'))
  )
  order by p.payroll_month desc
$$;
revoke all on function public.published_payroll_months() from public, anon;
grant execute on function public.published_payroll_months() to authenticated, service_role;

-- Manual entry publishes one employee's slip. Compare the prior value to prevent lost updates.
create or replace function public.save_employee_payroll_month(
  p_employee uuid, p_month date, p_fields jsonb, p_previous jsonb, p_actor uuid
) returns void language plpgsql security invoker set search_path = '' as $$
declare existing jsonb;
begin
  if not exists (select 1 from public.user_roles where user_id=p_actor and role='hr_admin') then
    raise exception 'HR administrator access required';
  end if;
  if p_month is null or extract(day from p_month) <> 1
    or p_fields is null or jsonb_typeof(p_fields) <> 'object' or p_fields = '{}'::jsonb then
    raise exception 'Invalid payroll record';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_employee::text || p_month::text, 0));
  select fields into existing from public.monthly_payroll
    where employee_id=p_employee and payroll_month=p_month for update;
  if existing is distinct from p_previous then
    raise exception 'Payroll record changed; reload before saving';
  end if;
  insert into public.monthly_payroll(employee_id,payroll_month,fields)
    values(p_employee,p_month,p_fields)
    on conflict (employee_id,payroll_month) do update set fields=excluded.fields;
end;
$$;
grant update on public.monthly_payroll to service_role;
revoke all on function public.save_employee_payroll_month(uuid,date,jsonb,jsonb,uuid) from public, anon, authenticated;
grant execute on function public.save_employee_payroll_month(uuid,date,jsonb,jsonb,uuid) to service_role;

-- Preserve the production batch workflow while allowing any valid payroll month.
CREATE OR REPLACE FUNCTION public.apply_payroll_cycle(p_month date, p_actor uuid, p_employees jsonb, p_new jsonb, p_changes jsonb, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  item jsonb;
  employee public.employees%rowtype;
  ids jsonb := '{}'::jsonb;
  slips jsonb := '[]'::jsonb;
  generated jsonb := '[]'::jsonb;
  employee_id_value uuid;
  reference text;
  field_name text;
  new_value text;
  leaving date;
  changed integer := 0;
  published integer;
  existing_month boolean;
begin
  if not exists (select 1 from public.user_roles where user_id=p_actor and role in ('hr_admin','hr_admin_limited')) then
    raise exception 'HR administrator access required';
  end if;
  if p_month is null or extract(day from p_month) <> 1 then
    raise exception 'Invalid payroll month';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(260611, p_month - date '2026-10-01');
  existing_month := exists (select 1 from public.monthly_payroll where payroll_month=p_month);
  lock table public.employees in share row exclusive mode;
  for item in select value from jsonb_array_elements(p_employees) loop
    reference := item->>'reference';
    select * into strict employee from public.employees
      where id=(item->>'id')::uuid and employee_no=reference for update;
    if employee.updated_at is distinct from (item->>'updated_at')::timestamptz then
      raise exception 'Employee changed after preview';
    end if;
    ids := ids || jsonb_build_object(reference,employee.id);
  end loop;
  for item in select value from jsonb_array_elements(p_new) loop
    reference := item->>'reference';
    if ids ? reference or coalesce(btrim(item->>'name'),'')='' or coalesce(btrim(item->>'designation'),'')='' then
      raise exception 'Invalid new employee';
    end if;
    if exists (select 1 from public.employees e
      where regexp_replace(lower(e.full_name),'[^a-z0-9]','','g') =
            regexp_replace(lower(item->>'name'),'[^a-z0-9]','','g')) then
      raise exception 'Possible duplicate new employee';
    end if;
    item:=jsonb_set(item,'{designation}',to_jsonb(hrms_private.register_bulk_designation(item->>'designation')));
    insert into public.employees(employee_no,full_name,designation,employment_state)
      values (nextval('public.employee_number_sequence')::text,btrim(item->>'name'),btrim(item->>'designation'),'active')
      returning * into employee;
    insert into public.employee_details(employee_id) values(employee.id);
    ids := ids || jsonb_build_object(reference,employee.id);
    generated := generated || jsonb_build_array(jsonb_build_object('employee_no',employee.employee_no,'name',employee.full_name));
  end loop;
  for item in select value from jsonb_array_elements(p_changes) loop
    employee_id_value := (ids->>(item->>'reference'))::uuid;
    field_name := item->>'field';
    new_value := item->>'value';
    if employee_id_value is null or field_name is null or new_value is null or length(new_value)>1000 then
      raise exception 'Invalid employee change';
    end if;
    if field_name='deactivate' then
      leaving := nullif(new_value,'')::date;
      if leaving > (now() at time zone 'Asia/Karachi')::date then raise exception 'Future leaving date'; end if;
      select * into strict employee from public.employees where id=employee_id_value;
      update public.employees set employment_state='inactive',
        leaving_date=coalesce(leaving,employees.leaving_date),updated_at=now()
        where id=employee_id_value
          and (employment_state <> 'inactive' or (leaving is not null and leaving_date is distinct from leaving));
      if found then
        insert into public.employee_action_audit(employee_id,employee_no,action,actor_id,reason)
          values(employee_id_value,employee.employee_no,'deactivate',p_actor,'Approved payroll review for ' || p_month::text);
        changed := changed+1;
      end if;
    elsif field_name in ('designation','department','location') and btrim(new_value)<>'' then
      update public.employees set
        designation=case when field_name='designation' then new_value else designation end,
        department=case when field_name='department' then new_value else department end,
        location=case when field_name='location' then new_value else location end,
        updated_at=now()
        where id=employee_id_value and to_jsonb(employees)->>field_name is distinct from new_value;
      if found then changed := changed+1; end if;
    elsif field_name in ('date_of_joining','new_card','notes') and btrim(new_value)<>'' then
      if field_name='date_of_joining' then perform new_value::date; end if;
      insert into public.employee_details(employee_id,profile)
        values (employee_id_value,jsonb_build_object(field_name,new_value))
        on conflict (employee_id) do update set
          profile=jsonb_set(coalesce(employee_details.profile,'{}'::jsonb),array[field_name],
            to_jsonb(case when field_name='notes' then concat_ws(E'\n\n',nullif(employee_details.profile->>'notes',''),new_value) else new_value end)),
          updated_at=now()
        where case when field_name='notes' then strpos(coalesce(employee_details.profile->>'notes',''),new_value)=0 else employee_details.profile->>field_name is distinct from new_value end;
      if found then changed := changed+1; end if;
    else
      raise exception 'Unsupported employee change';
    end if;
  end loop;
  for item in select value from jsonb_array_elements(p_rows) loop
    employee_id_value := (ids->>(item->>'reference'))::uuid;
    if employee_id_value is null then raise exception 'Payroll employee missing'; end if;
    slips := slips || jsonb_build_array(jsonb_build_object('employee_id',employee_id_value,'fields',item->'fields'));
  end loop;
  if existing_month then
    if jsonb_array_length(p_new)<>0 or
       (select count(*) from public.monthly_payroll where payroll_month=p_month)<>jsonb_array_length(slips) or
       (select count(distinct value->>'employee_id') from jsonb_array_elements(slips))<>jsonb_array_length(slips) or
       exists (select 1 from jsonb_array_elements(slips) s
        left join public.monthly_payroll mp on mp.payroll_month=p_month and mp.employee_id=(s.value->>'employee_id')::uuid
        where (mp.fields-'new_card'::text) is distinct from ((s.value->'fields')-'new_card'::text)) then
      raise exception 'Workbook pay figures differ from published payroll';
    end if;
    published := 0;
  else
    published := public.publish_monthly_payroll(p_month,slips,p_actor);
  end if;
  return jsonb_build_object('published',published,'changed',changed,'created',generated);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.publish_monthly_payroll(p_month date, p_rows jsonb, p_actor uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare inserted integer;
begin
  if not exists (select 1 from public.user_roles where user_id = p_actor and role in ('hr_admin','hr_admin_limited')) then
    raise exception 'HR administrator access required';
  end if;
  if p_month is null or extract(day from p_month) <> 1 then
    raise exception 'Invalid payroll month';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Invalid payroll rows';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 2000 then
    raise exception 'Invalid payroll row count';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(260611, (p_month - date '2026-10-01'));
  if exists (select 1 from public.monthly_payroll where payroll_month = p_month) then
    raise exception 'This payroll month is already published';
  end if;
  insert into public.monthly_payroll(employee_id, payroll_month, fields)
    select r.employee_id, p_month, r.fields
    from jsonb_to_recordset(p_rows) as r(employee_id uuid, fields jsonb);
  get diagnostics inserted = row_count;
  return inserted;
end;
$function$
;

