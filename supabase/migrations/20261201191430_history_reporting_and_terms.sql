create or replace function hrms_private.capture_employee_org() returns void
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(20261201,2);
  with snapshots as (
    select e.id, jsonb_build_object(
      'Employee ID', e.employee_no, 'Position ID',p.id,'Position',coalesce(p.position_title,e.legacy_designation_text),
      'Designation ID',g.id,'Designation',g.title,'Department ID',d.id,'Department',d.name,
      'Sub-department ID',s.id,'Sub-department',s.name,'Reporting position ID',rp.id,
      'Reporting position',rp.position_title,'Effective manager', managers.manager_name,
      'Effective manager employee IDs',managers.manager_no,'Employment status',e.employment_state
    ) as state
    from public.employee_records e
    left join public.position_records p on p.id=e.position_id
    left join public.position_records rp on rp.id=p.reports_to_position_id
    left join public.designations g on g.id=p.designation_id
    left join public.departments s on s.id=p.department_id
    left join public.organisation_departments d on d.id=s.parent_department_id
    left join hrms_private.employee_reporting_hierarchy managers on managers.employee_id=e.id
  )
  insert into hrms_private.employee_org_history(employee_id,effective_on,values_at_date)
  select s.id,(statement_timestamp() at time zone 'Asia/Karachi')::date,s.state from snapshots s
  left join lateral (select h.values_at_date from hrms_private.employee_org_history h
    where h.employee_id=s.id order by h.effective_on desc,h.version_id desc limit 1) last on true
  where last.values_at_date is distinct from s.state
  on conflict(employee_id,transaction_id) do update set values_at_date=excluded.values_at_date;
end $$;

drop trigger record_employee_org_history on public.manager_team_links;
-- Repair the opening manager fields before publishing the report.
update hrms_private.employee_org_history h set values_at_date=h.values_at_date ||
 jsonb_build_object('Effective manager',r.manager_name,'Effective manager employee IDs',r.manager_no)
from hrms_private.employee_reporting_hierarchy r where r.employee_id=h.employee_id
and h.transaction_id=(select min(transaction_id) from hrms_private.employee_org_history);
create function public.record_employee_salary_terms(target uuid, applies_on date, terms jsonb, source_note text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if public.is_hr_admin() is not true then raise exception 'HR administrator required' using errcode='42501'; end if;
 if applies_on is null or applies_on < date '2026-12-01' or applies_on > (now() at time zone 'Asia/Karachi')::date then raise exception 'Choose an effective date between 1 December and today'; end if;
 if jsonb_typeof(terms) is distinct from 'object' or terms='{}' or exists(select from jsonb_each(terms) t where length(trim(t.key))=0 or jsonb_typeof(t.value)<>'number' or (t.value::text)::numeric<0) then raise exception 'Enter confirmed non-negative salary amounts'; end if;
 if nullif(trim(source_note),'') is null then raise exception 'Identify the source'; end if;
 perform 1 from public.employee_records where id=target for update;
 if not found then raise exception 'Unknown employee'; end if;
 if exists(select from hrms_private.employee_salary_history where employee_id=target and effective_on=applies_on and values_at_date=terms and evidence=trim(source_note) and version_id=(select max(version_id) from hrms_private.employee_salary_history where employee_id=target and effective_on=applies_on)) then return; end if;
 insert into hrms_private.employee_salary_history(employee_id,effective_on,values_at_date,evidence) values(target,applies_on,terms,trim(source_note));
end $$;
revoke all on function public.record_employee_salary_terms(uuid,date,jsonb,text) from public,anon;
grant execute on function public.record_employee_salary_terms(uuid,date,jsonb,text) to authenticated;