-- Keep historical employee-manager fields out of active reporting and prevent new assignments.
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.manager_team_links FROM anon, authenticated;

CREATE OR REPLACE VIEW hrms_private.employee_reporting_hierarchy AS
SELECT e.id AS employee_id, d.name AS department,
       coalesce(contact.manager_title,parent.position_title) AS manager_title,
       contact.manager_name, contact.manager_no,
       CASE WHEN seat.id IS NULL THEN 'position_unassigned'
            WHEN seat.is_reporting_root THEN 'root'
            WHEN parent.id IS NULL THEN 'parent_unassigned'
            WHEN contact.manager_name IS NULL THEN 'vacant'
            ELSE 'occupied' END AS status
FROM public.employee_records e
LEFT JOIN public.position_records seat ON seat.id=e.position_id
LEFT JOIN public.departments d ON d.id=seat.department_id
LEFT JOIN public.position_records parent ON parent.id=seat.reports_to_position_id
LEFT JOIN LATERAL (
  SELECT c.manager_title,
         string_agg(c.manager_name, ', ' ORDER BY c.manager_name,c.manager_no) AS manager_name,
         string_agg(c.manager_no, ', ' ORDER BY c.manager_name,c.manager_no) AS manager_no
  FROM hrms_private.position_reporting_contacts c
  WHERE c.seat_id=seat.id
  GROUP BY c.manager_title
) contact ON true;

CREATE OR REPLACE FUNCTION hrms_private.leave_admin(p_action text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_year int;v_id uuid;v_user uuid;v_type text;v_taken int;v_total int;v_used int;v_dates date[];v_old public.leave_openings%rowtype;v_from date;v_to date;
begin
 if not hrms_private.leave_hr() then raise exception 'HR administrator access required' using errcode='42501';end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' then raise exception 'Invalid setup' using errcode='22023';end if;
 v_year=(p_payload->>'year')::int;
 if p_action='policy' then
  if v_year is null or v_year not between 2020 and 2100 then raise exception 'Choose a valid year' using errcode='22023';end if;
  perform pg_advisory_xact_lock(4242,v_year);perform 1 from public.leave_policies where year=v_year for update;
  if exists(select 1 from public.leave_requests where year=v_year) then raise exception 'This year has requests. Keep its counting rules intact; use individual balances for entitlement corrections.' using errcode='22023';end if;
  insert into public.leave_policies(year,annual,sick,casual,weekdays_only,holidays) values(v_year,(p_payload->>'annual')::int,(p_payload->>'sick')::int,(p_payload->>'casual')::int,(p_payload->>'weekdays_only')::boolean,'{}') on conflict(year) do update set annual=excluded.annual,sick=excluded.sick,casual=excluded.casual,weekdays_only=excluded.weekdays_only;
 elsif p_action='opening' then perform hrms_private.ensure_leave_policy_year(v_year);
  v_id=(p_payload->>'employee_id')::uuid;v_type=p_payload->>'leave_type';v_total=(p_payload->>'entitlement')::int;v_taken=(p_payload->>'taken')::int;
  if v_type is null or v_type<>all(array['annual','sick','casual']) or v_total is null or v_taken is null or v_taken<0 or v_total<v_taken then raise exception 'Enter a valid entitlement and opening usage' using errcode='22023';end if;
  perform 1 from public.employees where id=v_id for update;
  select coalesce(sum(days),0) into v_used from public.leave_requests where employee_id=v_id and year=v_year and leave_type=v_type and status in ('approved','pending');
  if v_total<v_taken+v_used then raise exception 'Entitlement cannot be less than opening usage plus approved and pending days' using errcode='22023';end if;
  select * into v_old from public.leave_openings where employee_id=v_id and year=v_year and leave_type=v_type;
  insert into public.leave_openings(employee_id,year,leave_type,entitlement,taken,confirmed_by) values(v_id,v_year,v_type,v_total,v_taken,auth.uid()) on conflict(employee_id,year,leave_type) do update set entitlement=excluded.entitlement,taken=excluded.taken,confirmed_by=excluded.confirmed_by,confirmed_at=now();
 elsif p_action='holiday_add' then
  v_from=(p_payload->>'from')::date;v_to=coalesce((p_payload->>'to')::date,v_from);
  if v_year is null or v_year not between 2020 and 2100 or v_from is null or v_to<v_from or v_to-v_from>30 or v_from<make_date(v_year,7,1) or v_to>=make_date(v_year+1,7,1) or coalesce(length(btrim(p_payload->>'name')),0) not between 1 and 80 then raise exception 'Enter a holiday name and dates inside the selected fiscal year (1 July to 30 June, up to 31 days)' using errcode='22023';end if;
  perform pg_advisory_xact_lock(4243,v_year);
  perform hrms_private.leave_holiday_materialize(v_year);
  insert into public.leave_holidays(fy,holiday_date,name,needs_review,created_by)
  select v_year,g::date,btrim(p_payload->>'name'),coalesce((p_payload->>'needs_review')::boolean,false),auth.uid() from generate_series(v_from::timestamp,v_to::timestamp,interval '1 day') g
  on conflict(holiday_date) do update set name=excluded.name,needs_review=excluded.needs_review;
  perform hrms_private.leave_recalculate(v_year);
 elsif p_action in ('holiday_delete','holiday_confirm') then
  v_from=(p_payload->>'date')::date;
  if v_year is null or v_from is null then raise exception 'Choose a holiday' using errcode='22023';end if;
  perform pg_advisory_xact_lock(4243,v_year);
  perform hrms_private.leave_holiday_materialize(v_year);
  if p_action='holiday_delete' then delete from public.leave_holidays where fy=v_year and holiday_date=v_from;
  else update public.leave_holidays set needs_review=false where fy=v_year and holiday_date=v_from;end if;
  if not found then raise exception 'Holiday not found. Refresh the page.' using errcode='22023';end if;
  if p_action='holiday_delete' then perform hrms_private.leave_recalculate(v_year);end if;
 else raise exception 'Unsupported setup action' using errcode='22023';end if;
 insert into public.leave_admin_audit(actor_id,action,details) values(auth.uid(),p_action,p_payload||case when p_action='opening' then jsonb_build_object('previous',to_jsonb(v_old)) else '{}'::jsonb end);
 return jsonb_build_object('ok',true);
end $function$;

CREATE OR REPLACE FUNCTION hrms_private.my_employee_profile()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_employee public.employees%rowtype; v_detail public.employee_details%rowtype;
begin
 if auth.uid() is null then raise exception 'Sign in required' using errcode='42501'; end if;
 select e.* into v_employee from public.employee_accounts a
 join public.employees e on e.id=a.employee_id
 where a.user_id=auth.uid() and a.is_active and not a.must_change_password
 and e.employment_state<>'inactive';
 if not found then raise exception 'An active employee account and completed password setup are required' using errcode='42501'; end if;
 select * into v_detail from public.employee_details where employee_id=v_employee.id;
 return jsonb_build_object('hierarchy',(select to_jsonb(h) from hrms_private.employee_reporting_hierarchy h where h.employee_id=v_employee.id),
  'employee',jsonb_build_object('employee_no',v_employee.employee_no,'full_name',v_employee.full_name,
   'designation',v_employee.designation,'department',v_employee.department,'location',v_employee.location,
   'employment_state',v_employee.employment_state,'source_note',v_employee.source_note),
  'contacts',coalesce((select jsonb_object_agg(key,value) from jsonb_each(coalesce(v_detail.profile,'{}'::jsonb))
   where key=any(array['mobile','personal_mobile','personal_email','personal_address'])),'{}'::jsonb),
  'personal',coalesce((select jsonb_object_agg(key,value) from jsonb_each(coalesce(v_detail.profile,'{}'::jsonb))
   where key=any(array['gender','cnic_passport','email','date_of_birth','permanent_address','emergency_contact_full_name','emergency_contact_relationship','primary_emergency_contact_number','alternative_emergency_number','previous_employer_company_name','previous_designation','previous_employment_start','previous_employment_end','highest_qualification_level','latest_education','education_start','education_end'])),'{}'::jsonb),
  'employment',coalesce((select jsonb_object_agg(key,value) from jsonb_each(coalesce(v_detail.profile,'{}'::jsonb))
   where key=any(array['employment_type','date_of_joining','work_location_mobility','probation','offer_date','acceptance_joining_confirmation_due'])),'{}'::jsonb),
  'rewards',coalesce((select jsonb_object_agg(key,value) from jsonb_each(coalesce(v_detail.profile,'{}'::jsonb))
   where key=any(array['medical_hospitalisation_limit_person_year_pkr','life_insurance','car_entitlement','salary_transfer_method','bank_name','bank_branch','bank_account_title','bank_account_number','iban'])),'{}'::jsonb),
  'payroll_sep_2026',coalesce((select jsonb_object_agg(key,value) from jsonb_each(coalesce(v_detail.payroll_sep_2026,'{}'::jsonb))
   where key=any(array['new_card','no_days','gross_fixed_salary_rs','salary_earned_rs','over_time_minutes','over_time_incentive_variable_pay','bonus_others','deductions_loans_others','salary_arrears_others','fuel_allowance_vehicle_allow','total_compensation_rs','wht_tax_deductions_rs','lease_instalment_other_deduction','provident_fund_deductions','payable_salary_rs'])), '{}'::jsonb),
  'core_updated_at',v_employee.updated_at, 'profile_updated_at',v_detail.updated_at
 );
end $function$;

CREATE OR REPLACE FUNCTION hrms_private.update_my_employee_profile(p_patch jsonb, p_expected_core_updated_at timestamp with time zone, p_expected_profile_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_employee public.employees%rowtype; v_detail public.employee_details%rowtype;
 v_key text; v_value jsonb; v_patch jsonb:='{}'::jsonb; v_details_patch jsonb:='{}'::jsonb; v_changed text[]:=array[]::text[];
 v_core_keys text[]:=array['full_name','designation','department','location','source_note'];
 v_detail_keys text[]:=array['gender','cnic_passport','email','employment_type','date_of_joining','work_location_mobility','probation','date_of_birth','permanent_address','emergency_contact_full_name','emergency_contact_relationship','primary_emergency_contact_number','alternative_emergency_number','previous_employer_company_name','previous_designation','previous_employment_start','previous_employment_end','highest_qualification_level','latest_education','education_start','education_end','offer_date','acceptance_joining_confirmation_due','salary_transfer_method','bank_name','bank_branch','bank_account_title','bank_account_number','iban'];
begin
 if p_patch is null or jsonb_typeof(p_patch)<>'object' then raise exception 'Profile changes must be an object' using errcode='22023'; end if;
 for v_key,v_value in select key,value from jsonb_each(p_patch) loop
  if not(v_key=any(v_core_keys||v_detail_keys)) then raise exception 'This field cannot be edited' using errcode='42501'; end if;
  if jsonb_typeof(v_value) not in ('string','null') then raise exception 'Profile values must be text' using errcode='22023'; end if;
  v_value=to_jsonb(btrim(coalesce(v_value#>>'{}','')));
  if v_key='highest_qualification_level' and (v_value#>>'{}') not in ('','Matric','Intermediate','Diploma','Bachelor’s','Master’s','Other') then raise exception 'Choose a valid highest qualification level' using errcode='22023'; end if;
  if length(v_value#>>'{}')>1000 then raise exception 'Profile value is too long' using errcode='22023'; end if;
  if v_key='full_name' and (v_value#>>'{}')='' then raise exception 'Full name is required' using errcode='22023'; end if;
  if v_key='email' and (v_value#>>'{}')<>'' and (length(v_value#>>'{}')>254 or (v_value#>>'{}')!~'^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then raise exception 'Enter a valid work email address' using errcode='22023'; end if;
  v_patch=v_patch||jsonb_build_object(v_key,v_value);
 end loop;
 select e.id into v_employee.id from public.employee_records e
 where e.id=(select a.employee_id from public.employee_accounts a
  where a.user_id=auth.uid() and a.is_active and not a.must_change_password for share)
 and e.employment_state<>'inactive'
 for update; if found then select e.* into strict v_employee from public.employees e where e.id=v_employee.id; end if;
 if not found then raise exception 'Active employee sign-in required' using errcode='42501'; end if;
 select * into v_detail from public.employee_details where employee_id=v_employee.id for update;
 if v_employee.updated_at is distinct from p_expected_core_updated_at or v_detail.updated_at is distinct from p_expected_profile_updated_at then
  raise exception 'Your profile changed elsewhere. Reload before saving.' using errcode='40001';
 end if;
 for v_key,v_value in select key,value from jsonb_each(v_patch) loop
  if v_key=any(v_core_keys) then
   if coalesce(to_jsonb(v_employee)->>v_key,'') is distinct from (v_value#>>'{}') then v_changed=array_append(v_changed,v_key); end if;
  elsif coalesce(v_detail.profile->>v_key,'') is distinct from (v_value#>>'{}') then
   v_changed=array_append(v_changed,v_key);v_details_patch=v_details_patch||jsonb_build_object(v_key,v_value);
  end if;
 end loop;
 if cardinality(v_changed)=0 then return hrms_private.my_employee_profile(); end if;
 if v_changed&&v_core_keys then
  update public.employees set
   full_name=case when v_patch?'full_name' then v_patch->>'full_name' else full_name end,
   designation=case when v_patch?'designation' then nullif(v_patch->>'designation','') else designation end,
   department=case when v_patch?'department' then nullif(v_patch->>'department','') else department end,
   location=case when v_patch?'location' then nullif(v_patch->>'location','') else location end,
   source_note=case when v_patch?'source_note' then nullif(v_patch->>'source_note','') else source_note end,
   updated_at=clock_timestamp()
  where id=v_employee.id;
 end if;
 if v_details_patch<>'{}'::jsonb then
  insert into public.employee_details(employee_id,profile,updated_at)
  values(v_employee.id,v_details_patch,clock_timestamp())
  on conflict(employee_id) do update set profile=public.employee_details.profile||excluded.profile,updated_at=clock_timestamp();
 end if;
 insert into public.employee_profile_updates(employee_id,actor_id,changed_fields) values(v_employee.id,auth.uid(),v_changed);
 return hrms_private.my_employee_profile();
end $function$;

CREATE OR REPLACE FUNCTION hrms_private.my_profile_options()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if not public.is_hr_admin() and not exists(
   select 1 from public.employee_accounts a join public.employees e on e.id=a.employee_id
   where a.user_id=auth.uid() and a.is_active and not a.must_change_password and e.employment_state<>'inactive'
 ) then raise exception 'Active employee sign-in required' using errcode='42501'; end if;
 return jsonb_build_object(
   'department_designations',coalesce((
     select jsonb_agg(jsonb_build_object('id',g.id,'department_id',null,'department',null,'title',g.title) order by g.title)
     from public.designations g),'[]'::jsonb),
   'department_options',coalesce((
     select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name)
     from public.departments),'[]'::jsonb)
 ) || (
 select jsonb_build_object(
  'department',coalesce((select jsonb_agg(value order by value) from(select distinct department as value from public.employees where nullif(btrim(department),'') is not null)s),'[]'::jsonb),
  'location',coalesce((select jsonb_agg(value order by value) from(select distinct location as value from public.employees where nullif(btrim(location),'') is not null)s),'[]'::jsonb),
  'employment_type',(select jsonb_agg(value order by value) from(select unnest(array['Permanent','Contractual','Consultant','Daily wages','Fixed-term']) as value union select distinct profile->>'employment_type' from public.employee_details where nullif(btrim(profile->>'employment_type'),'') is not null)s),
  'work_location_mobility',coalesce((select jsonb_agg(value order by value) from(select unnest(array['remote','on-site','hybrid','Wherever required as deemed appropriate by the company as per role']) as value union select distinct profile->>'work_location_mobility' as value from public.employee_details where nullif(btrim(profile->>'work_location_mobility'),'') is not null)s),'[]'::jsonb)
 )
);
end $function$;

CREATE OR REPLACE FUNCTION public.my_employee_organisation()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'department_code',org.id,
    'department',org.name,
    'subdepartment_code',dep.department_code,
    'subdepartment',dep.name,
    'position_code',seat.position_code,
    'position_title',seat.position_title,
    'designation_code',ds.designation_code,
    'designation',ds.title,
    'location',seat.location,
    'reports_to_position_code',parent.position_code,
    'reports_to_position_title',parent.position_title,
    'reports_to_employee_name',CASE
      WHEN seat.is_reporting_root THEN 'Top position'
      WHEN parent.id IS NULL THEN NULL
      ELSE COALESCE((
        SELECT string_agg(manager.full_name, ', ' ORDER BY manager.full_name)
        FROM public.employee_records manager
        WHERE manager.position_id=parent.id AND manager.employment_state='active'
      ),'Vacant')
    END,
    'reports_to_status',CASE
      WHEN seat.id IS NULL THEN NULL
      WHEN seat.is_reporting_root THEN 'top_position'
      WHEN parent.id IS NULL THEN 'unassigned'
      WHEN EXISTS (
        SELECT 1 FROM public.employee_records manager
        WHERE manager.position_id=parent.id AND manager.employment_state='active'
      ) THEN 'occupied'
      ELSE 'vacant'
    END,
    'effective_manager_position_code',contact.position_code,
    'effective_manager_position_title',contact.position_title,
    'effective_manager_name',contact.manager_name,
    'reporting_fallback_used',parent.id IS NOT NULL AND contact.position_id IS NOT NULL AND contact.position_id<>parent.id
  )
  FROM public.employee_accounts account
  JOIN public.employee_records employee ON employee.id=account.employee_id
  LEFT JOIN public.position_records seat ON seat.id=employee.position_id
  LEFT JOIN public.departments dep ON dep.id=seat.department_id
  LEFT JOIN public.organisation_departments org ON org.id=dep.parent_department_id
  LEFT JOIN public.designations ds ON ds.id=seat.designation_id
  LEFT JOIN public.position_records parent ON parent.id=seat.reports_to_position_id
  LEFT JOIN LATERAL (
    SELECT p.id AS position_id, p.position_code, p.position_title,
      string_agg(c.manager_name, ', ' ORDER BY c.manager_name, c.manager_no) AS manager_name
    FROM hrms_private.position_reporting_contacts c
    JOIN public.position_records p ON p.id=c.manager_position_id
    WHERE c.seat_id=seat.id
    GROUP BY p.id
  ) contact ON true
  WHERE account.user_id=auth.uid()
    AND account.is_active
    AND NOT account.must_change_password
    AND employee.employment_state<>'inactive'
$function$;

CREATE OR REPLACE FUNCTION public.my_direct_team_positions()
 RETURNS TABLE(position_id bigint, position_title text, employee_no text, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select child.id, child.position_title, member.employee_no::text, member.full_name::text
 from public.employee_accounts account
 join public.employee_records holder on holder.id=account.employee_id
 join public.position_records child on exists (
   select 1 from hrms_private.position_reporting_contacts c
   where c.seat_id=child.id and c.manager_id=holder.id
 )
 left join public.employee_records member on member.position_id=child.id and member.employment_state='active'
 where account.user_id=auth.uid() and account.is_active and not account.must_change_password and holder.employment_state='active'
 order by child.position_title,child.id,member.employee_no
$function$;

CREATE OR REPLACE FUNCTION hrms_private.leave_action(p_action text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_charge numeric;v_hours text;v_year int;v_routed boolean;v_id uuid;v_req public.leave_requests%rowtype;v_policy public.leave_policies%rowtype;v_open public.leave_openings%rowtype;v_start date;v_end date;v_dates date[];v_manager uuid;v_user uuid;v_count int;v_used numeric;v_type text;v_name text;v_decision text;
begin
 if auth.uid() is null then raise exception 'Sign in required' using errcode='42501';end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' then raise exception 'Invalid request' using errcode='22023';end if;
 if not hrms_private.leave_hr() then v_id=case when p_action='decide' then hrms_private.leave_approval_actor() else hrms_private.leave_actor() end;else select a.employee_id into v_id from public.employee_accounts a join public.employees e on e.id=a.employee_id where a.user_id=auth.uid() and a.is_active and not a.must_change_password and e.employment_state<>'inactive';end if;
 if p_action='read' then update public.work_inbox set read_at=coalesce(read_at,now()) where id=(p_payload->>'id')::uuid and recipient_user_id=auth.uid();return jsonb_build_object('ok',true);end if;
 if v_id is null then raise exception 'An active employee account is required for leave requests or manager decisions' using errcode='42501';end if;
 if p_action='submit' then
  v_type=p_payload->>'leave_type';v_start=(p_payload->>'start_date')::date;v_end=(p_payload->>'end_date')::date;
  if v_type is null or v_type<>all(array['annual','sick','casual','maternity','unpaid']) or v_start is null or v_end is null or v_end<v_start or extract(year from (v_start-interval '6 months'))<>extract(year from (v_end-interval '6 months')) or v_end-v_start>366 or nullif(btrim(p_payload->>'reason'),'') is null or length(p_payload->>'reason')>2000 then raise exception 'Enter a leave type, dates within one leave year, and a reason (up to 2000 characters)' using errcode='22023';end if;
  perform 1 from public.employee_records where id=v_id for update;
  v_year=extract(year from (v_start-interval '6 months'))::int;
  perform hrms_private.ensure_leave_policy_year(v_year); select * into v_policy from public.leave_policies where year=v_year for share;
  if v_policy.year is null then raise exception 'HR must configure this leave year first' using errcode='22023';end if;
  select * into v_open from public.leave_openings where employee_id=v_id and year=v_policy.year and leave_type=v_type for share;
  if v_open.employee_id is null and v_type in ('annual','sick','casual') then raise exception 'HR must verify your opening leave balance first' using errcode='22023';end if;
  select count(*),min(manager_employee_id::text)::uuid into v_count,v_manager from hrms_private.leave_reporting_links where member_employee_id=v_id;
  if v_count<>1 or v_manager=v_id then raise exception 'Your reporting position must resolve to one active manager' using errcode='22023';end if;
  select a.user_id into v_user from public.employee_accounts a join public.employees e on e.id=a.employee_id where a.employee_id=v_manager and a.is_active and e.employment_state<>'inactive';
  if v_user is null then raise exception 'Your line manager needs an active sign-in account' using errcode='22023';end if;
  select array_agg(d::date order by d) into v_dates from generate_series(v_start::timestamp,v_end::timestamp,interval '1 day') d where v_type in ('maternity','unpaid') or ((not v_policy.weekdays_only or extract(isodow from d)<6) and not(d::date=any(hrms_private.leave_holiday_dates(v_policy.year))));
  if coalesce(cardinality(v_dates),0)=0 then raise exception 'These dates contain no chargeable leave days' using errcode='22023';end if;
  if exists(select 1 from public.leave_requests where employee_id=v_id and status in ('pending','approved') and daterange(start_date,end_date,'[]') && daterange(v_start,v_end,'[]')) then raise exception 'These dates overlap another pending or approved request' using errcode='22023';end if;
  select coalesce(sum(days),0) into v_used from public.leave_requests where employee_id=v_id and year=v_policy.year and leave_type=v_type and status in ('pending','approved');
  v_charge=cardinality(v_dates);
  v_hours=p_payload->>'hours';
  if v_hours is not null then
   if v_type<>'casual' or v_start<>v_end or v_hours not in ('2','4') then
    raise exception 'Partial leave requires one Casual Leave date and two or four hours' using errcode='22023';
   end if;
   v_charge=case when v_hours='2' then 0.25 else 0.5 end;
  end if;
  if v_type='maternity' and v_charge<>84 then raise exception 'Maternity Leave requires 84 consecutive calendar days' using errcode='22023';end if;
  if v_type in ('annual','sick','casual') and v_open.entitlement-v_open.taken-v_used<v_charge then raise exception 'Insufficient available leave balance; pending requests reserve days' using errcode='22023';end if;
  insert into public.leave_requests(employee_id,manager_employee_id,year,leave_type,start_date,end_date,charge_dates,days,reason) values(v_id,v_manager,v_policy.year,v_type,v_start,v_end,v_dates,v_charge,btrim(p_payload->>'reason')) returning * into v_req;
  if v_user=auth.uid() then raise exception 'A requester cannot approve their own leave' using errcode='22023';end if;
  insert into hrms_private.leave_request_route(request_id,approvers) values(v_req.id,array[v_user]);
  select full_name into v_name from public.employees where id=v_id;
  perform hrms_private.leave_notify(v_user,'leave_request','Leave approval requested',v_name||' requested '||v_req.days||' day(s) of '||v_type||' leave, '||v_start||' to '||v_end||'. Open the request to review.',v_req.id);
  return jsonb_build_object('id',v_req.id,'days',v_req.days);
 elsif p_action in ('decide','cancel') then
  select employee_id into v_manager from public.leave_requests where id=(p_payload->>'id')::uuid;
  perform 1 from public.employee_records where id=v_manager for update;
  select * into v_req from public.leave_requests where id=(p_payload->>'id')::uuid for update;
  if v_req.id is null then raise exception 'Request not available' using errcode='42501';end if;
  if v_req.status<>'pending' then raise exception 'This request has already been handled. Refresh the page.' using errcode='40001';end if;
  if p_action='cancel' then
   if v_req.employee_id<>v_id then raise exception 'Only your own pending requests can be withdrawn' using errcode='42501';end if;v_decision='cancelled';
  else
   perform 1 from hrms_private.leave_request_route where request_id=v_req.id for update;
   v_routed=found;
   if not exists(select 1 from hrms_private.leave_reporting_links
     where manager_employee_id=v_id and member_employee_id=v_req.employee_id
       and 1=(select count(*) from hrms_private.leave_reporting_links where member_employee_id=v_req.employee_id))
   then raise exception 'Only the current position-derived manager can decide this request' using errcode='42501'; end if;
   v_decision=p_payload->>'decision';if v_decision is null or v_decision<>all(array['approved','rejected']) then raise exception 'Choose Approve or Reject' using errcode='22023';end if;
   if v_decision='rejected' and nullif(btrim(p_payload->>'note'),'') is null then raise exception 'Give a reason for rejecting this request' using errcode='22023';end if;
   if length(coalesce(p_payload->>'note',''))>2000 then raise exception 'Decision note must be at most 2000 characters' using errcode='22023';end if;
  end if;
  if v_routed then
   insert into hrms_private.leave_stage_decisions(request_id,stage,approver,decision,note)
   select request_id,stage,auth.uid(),v_decision,btrim(p_payload->>'note')
   from hrms_private.leave_request_route where request_id=v_req.id;
  end if;
  update public.leave_requests set status=v_decision,decision_note=btrim(p_payload->>'note'),decided_by=auth.uid(),decided_at=now() where id=v_req.id;
  update public.work_inbox set completed_at=now() where request_id=v_req.id and kind='leave_request';
  update public.workflow_email_outbox set status='cancelled' where inbox_id in(select id from public.work_inbox where request_id=v_req.id and kind='leave_request') and status in ('waiting_for_setup','pending','failed');
  select user_id into v_user from public.employee_accounts where employee_id=case when p_action='cancel' then v_req.manager_employee_id else v_req.employee_id end and is_active;
  if v_user is not null then perform hrms_private.leave_notify(v_user,'leave_decision','Leave request '||v_decision,'The '||v_req.leave_type||' leave request for '||v_req.start_date||' to '||v_req.end_date||' was '||v_decision||'.'||case when v_decision='rejected' then left(' Reason: '||btrim(p_payload->>'note'),1750) else '' end,v_req.id);end if;
  return jsonb_build_object('ok',true);
 end if;
 raise exception 'Unsupported action' using errcode='22023';
end $function$;

CREATE OR REPLACE FUNCTION hrms_private.leave_workspace(p_year integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id uuid;v_hr boolean;v_policy public.leave_policies%rowtype;v_result jsonb;v_manager jsonb;
begin
 v_hr=hrms_private.leave_hr();if not v_hr then v_id=hrms_private.leave_approval_actor();else select a.employee_id into v_id from public.employee_accounts a join public.employees e on e.id=a.employee_id where a.user_id=auth.uid() and a.is_active and not a.must_change_password and e.employment_state<>'inactive';end if;
 select * into v_policy from hrms_private.leave_policy_for_year(p_year);
 select jsonb_build_object('name',e.full_name,'designation',e.designation,'ready',count(*) over()=1 and coalesce(a.is_active,false) and e.employment_state<>'inactive') into v_manager from hrms_private.leave_reporting_links l join public.employees e on e.id=l.manager_employee_id left join public.employee_accounts a on a.employee_id=e.id where l.member_employee_id=v_id limit 1;
 select jsonb_build_object('is_hr',v_hr,'employee_id',v_id,'year',p_year,'policy',case when v_policy.year is null then null else to_jsonb(v_policy)||jsonb_build_object('holidays',to_jsonb(hrms_private.leave_holiday_dates(p_year))) end,'holiday_list',hrms_private.leave_holiday_list(p_year),'manager',v_manager,
 'balances',coalesce((select jsonb_agg(jsonb_build_object('type',k,'entitlement',coalesce(o.entitlement,(to_jsonb(v_policy)->>k)::int),'opening_taken',o.taken,'verified',o.employee_id is not null,
 'taken',coalesce(o.taken,0)+coalesce((select sum(r.days * cardinality(array(select d from unnest(r.charge_dates) d where d<=current_date)) / cardinality(r.charge_dates)) from public.leave_requests r where r.employee_id=v_id and r.year=p_year and r.leave_type=k and r.status='approved'),0),
 'approved',coalesce((select sum(days) from public.leave_requests r where r.employee_id=v_id and r.year=p_year and r.leave_type=k and r.status='approved'),0),
 'pending',coalesce((select sum(days) from public.leave_requests r where r.employee_id=v_id and r.year=p_year and r.leave_type=k and r.status='pending'),0))) from unnest(array['annual','sick','casual']) k left join public.leave_openings o on o.employee_id=v_id and o.year=p_year and o.leave_type=k),'[]'::jsonb),
 'requests',coalesce((select jsonb_agg(to_jsonb(q) order by q.created_at desc) from(select r.*,e.full_name as employee_name,e.employee_no,m.full_name as manager_name from public.leave_requests r join public.employees e on e.id=r.employee_id join public.employees m on m.id=r.manager_employee_id where r.employee_id=v_id and r.year=p_year)q),'[]'::jsonb),
 'approvals',coalesce((select jsonb_agg(to_jsonb(q) order by q.created_at desc) from(select r.*,e.full_name as employee_name,e.employee_no,
 (r.status='pending' AND current_manager.employee_id=v_id) AS can_decide
 from public.leave_requests r join public.employees e on e.id=r.employee_id left join hrms_private.leave_request_route route on route.request_id=r.id
 LEFT JOIN LATERAL (
   SELECT min(l.manager_employee_id::text)::uuid AS employee_id
   FROM hrms_private.leave_reporting_links l
   WHERE l.member_employee_id=r.employee_id
   HAVING count(*)=1
 ) current_manager ON r.status='pending'
 where r.year=p_year and (v_hr or (r.status='pending' and current_manager.employee_id=v_id)
   or (r.status<>'pending' and (r.decided_by=auth.uid()
     or (route.request_id is null and r.manager_employee_id=v_id)))))q),'[]'::jsonb),
 'team',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'name',e.full_name,'employee_no',e.employee_no,'user_id',a.user_id,'account_active',coalesce(a.is_active and not a.must_change_password,false))) from hrms_private.leave_reporting_links l join public.employees e on e.id=l.member_employee_id left join public.employee_accounts a on a.employee_id=e.id where l.manager_employee_id=v_id and e.employment_state<>'inactive' and exists(select 1 from public.user_roles where user_id=auth.uid() and role='manager')),'[]'::jsonb),
 'inbox',coalesce((select jsonb_agg(to_jsonb(q) order by q.created_at desc) from(select i.*,r.year as request_year from public.work_inbox i left join public.leave_requests r on r.id=i.request_id where recipient_user_id=auth.uid() order by i.created_at desc limit 200)q),'[]'::jsonb)) into v_result;
 if v_hr then v_result=v_result||jsonb_build_object(
 'employees',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'name',e.full_name,'employee_no',e.employee_no,'designation',e.designation,'account_active',coalesce(a.is_active and not a.must_change_password,false),'is_manager',exists(select 1 from public.user_roles where user_id=a.user_id and role='manager'),'user_id',a.user_id) order by e.employee_no) from public.employees e left join public.employee_accounts a on a.employee_id=e.id where e.employment_state<>'inactive'),'[]'::jsonb),
 'links',coalesce((select jsonb_agg(to_jsonb(l)) from hrms_private.leave_reporting_links l),'[]'::jsonb),
 'openings',coalesce((select jsonb_agg(to_jsonb(o)) from public.leave_openings o where year=p_year),'[]'::jsonb),
 'email_queue',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'subject',q.subject,'status',q.status,'created_at',q.created_at,'pilot',exists(select 1 from public.work_inbox i join hrms_private.leave_request_route route on route.request_id=i.request_id where i.id=q.inbox_id and i.kind in ('leave_request','leave_decision')))) from(select * from public.workflow_email_outbox order by created_at desc limit 100)q),'[]'::jsonb));end if;
 return v_result;
end $function$;

-- Archive legacy payload values in place while making employee reporting read-only.
CREATE FUNCTION hrms_private.preserve_historical_reporting()
RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
  IF TG_TABLE_NAME='employee_records' THEN
    IF TG_OP='INSERT' THEN
      NEW.reports_to_text := NULL;
    ELSE
      NEW.reports_to_text := OLD.reports_to_text;
    END IF;
  ELSIF TG_OP='INSERT' THEN
    NEW.profile := NEW.profile - 'line_manager_employee_no';
  ELSIF (NEW.profile -> 'line_manager_employee_no')
      IS DISTINCT FROM (OLD.profile -> 'line_manager_employee_no') THEN
    NEW.profile := NEW.profile - 'line_manager_employee_no';
    IF OLD.profile ? 'line_manager_employee_no' THEN
      NEW.profile := jsonb_set(coalesce(NEW.profile,'{}'::jsonb),'{line_manager_employee_no}',
        OLD.profile -> 'line_manager_employee_no');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER preserve_historical_reporting BEFORE INSERT OR UPDATE OF reports_to_text
ON public.employee_records FOR EACH ROW EXECUTE FUNCTION hrms_private.preserve_historical_reporting();
CREATE TRIGGER preserve_historical_reporting BEFORE INSERT OR UPDATE OF profile
ON public.employee_details FOR EACH ROW EXECUTE FUNCTION hrms_private.preserve_historical_reporting();
