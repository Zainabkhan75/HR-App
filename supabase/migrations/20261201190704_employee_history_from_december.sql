create table hrms_private.employee_org_history (
  version_id bigint generated always as identity primary key,
  employee_id uuid not null,
  effective_on date not null check (effective_on >= date '2026-12-01'),
  recorded_at timestamptz not null default clock_timestamp(),
  recorded_by uuid default auth.uid(),
  values_at_date jsonb not null,
  transaction_id bigint not null default txid_current(),
  unique(employee_id,transaction_id)
);
create index on hrms_private.employee_org_history(employee_id,effective_on,version_id);

create table hrms_private.employee_salary_history (
  version_id bigint generated always as identity primary key,
  employee_id uuid not null references public.employee_records(id),
  effective_on date not null check (effective_on >= date '2026-12-01'),
  recorded_at timestamptz not null default clock_timestamp(),
  recorded_by uuid default auth.uid(),
  values_at_date jsonb not null check(jsonb_typeof(values_at_date)='object'),
  evidence text not null check(length(trim(evidence))>0)
);
create index on hrms_private.employee_salary_history(employee_id,effective_on,version_id);
revoke all on hrms_private.employee_org_history, hrms_private.employee_salary_history from public,anon,authenticated;

create function hrms_private.capture_employee_org() returns void
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(20261201,2);
  with snapshots as (
    select e.id, jsonb_build_object(
      'Employee ID', e.employee_no, 'Position ID',p.id,'Position',coalesce(p.position_title,e.legacy_designation_text),
      'Designation ID',g.id,'Designation',g.title,'Department ID',d.id,'Department',d.name,
      'Sub-department ID',s.id,'Sub-department',s.name,'Reporting position ID',rp.id,
      'Reporting position',rp.position_title,'Effective manager', managers.names,
      'Effective manager employee IDs',managers.numbers,'Employment status',e.employment_state
    ) as state
    from public.employee_records e
    left join public.position_records p on p.id=e.position_id
    left join public.position_records rp on rp.id=p.reports_to_position_id
    left join public.designations g on g.id=p.designation_id
    left join public.departments s on s.id=p.department_id
    left join public.organisation_departments d on d.id=s.parent_department_id
    left join lateral (
      select string_agg(m.full_name,', ' order by m.employee_no) names,
             string_agg(m.employee_no::text,', ' order by m.employee_no) numbers
      from public.manager_team_links l join public.employee_records m on m.id=l.manager_employee_id
      where l.member_employee_id=e.id
    ) managers on true
  )
  insert into hrms_private.employee_org_history(employee_id,effective_on,values_at_date)
  select s.id,(statement_timestamp() at time zone 'Asia/Karachi')::date,s.state from snapshots s
  left join lateral (select h.values_at_date from hrms_private.employee_org_history h
    where h.employee_id=s.id order by h.effective_on desc,h.version_id desc limit 1) last on true
  where last.values_at_date is distinct from s.state
  on conflict(employee_id,transaction_id) do update set values_at_date=excluded.values_at_date;
end $$;
create function hrms_private.capture_employee_org_trigger() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform hrms_private.capture_employee_org();
  return null;
end $$;
revoke all on function hrms_private.capture_employee_org(),hrms_private.capture_employee_org_trigger() from public,anon,authenticated;
do $$ declare t text; begin
  foreach t in array array['employee_records','position_records','designations','departments','organisation_departments','manager_team_links'] loop
    execute format('create trigger record_employee_org_history after insert or update or delete on public.%I for each statement execute function hrms_private.capture_employee_org_trigger()',t);
  end loop;
end $$;
select hrms_private.capture_employee_org();

create function public.employee_history_rows(target uuid)
returns table(domain text,version_id bigint,effective_on date,recorded_at timestamptz,values_at_date jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.is_hr_admin() is not true then raise exception 'HR administrator required' using errcode='42501'; end if;
  return query
    select 'Organisation'::text,h.version_id,h.effective_on,h.recorded_at,h.values_at_date from hrms_private.employee_org_history h where h.employee_id=target
    union all select 'Salary'::text,h.version_id,h.effective_on,h.recorded_at,h.values_at_date from hrms_private.employee_salary_history h where h.employee_id=target;
end $$;
revoke all on function public.employee_history_rows(uuid) from public,anon;
grant execute on function public.employee_history_rows(uuid) to authenticated;
drop table public.designation_legacy_archive_20261121 restrict;