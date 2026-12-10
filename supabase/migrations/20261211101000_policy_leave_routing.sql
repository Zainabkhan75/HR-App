alter table public.leave_requests drop constraint leave_requests_leave_type_check,
 add constraint leave_requests_leave_type_check check(leave_type in ('annual','sick','casual','unpaid','maternity','hajj','marriage','paternity','compensatory'));
alter table hrms_private.leave_request_route add column policy_routed boolean not null default false;
create function hrms_private.is_leave_partner() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.employee_accounts a join public.employees e on e.id=a.employee_id where a.user_id=auth.uid() and a.is_active and not a.must_change_password and e.employment_state='active' and e.position_id=105)
$$;
revoke all on function hrms_private.is_leave_partner() from public,anon;
grant execute on function hrms_private.is_leave_partner() to authenticated;
create function hrms_private.policy_leave_route(emp uuid, manager_user uuid, req public.leave_requests, form jsonb)
returns uuid[] language plpgsql set search_path='' as $$
declare result uuid[]:=array[manager_user]; special text:=coalesce(form->>'policy_case','ordinary'); probation text:=form->>'on_probation'; needs_ceo boolean; needs_section boolean; candidate record; selected uuid; matches integer;
begin
 if special not in ('ordinary','combined','notice','compensatory','management','exception') then raise exception 'Choose a valid policy case' using errcode='22023'; end if;
 if probation='unsure' then raise exception 'Confirm your probation status with HR before submitting' using errcode='22023';end if;
 needs_ceo:=req.leave_type='hajj' or special in ('management','exception') or (probation='yes' and (req.leave_type='annual' or req.days>5)) or (req.leave_type='unpaid' and req.days>15);
 needs_section:=req.leave_type='compensatory' or needs_ceo or special in ('combined','notice','compensatory') or req.leave_type='unpaid';
 if not needs_section then return result;end if;
 for candidate in with recursive chain as (
 select p.id,p.reports_to_position_id,p.designation_id,array[p.id] seen,0 depth from public.employees e join public.position_records p on p.id=e.position_id where e.id=emp
 union all select p.id,p.reports_to_position_id,p.designation_id,c.seen||p.id,c.depth+1 from chain c join public.position_records p on p.id=c.reports_to_position_id where not p.id=any(c.seen) and p.archived_at is null)
 select * from chain where depth>0 and designation_id in (204,200) order by depth loop
 select count(*),min(a.user_id::text)::uuid into matches,selected from public.employees e left join public.employee_accounts a on a.employee_id=e.id and a.is_active where e.position_id=candidate.id and e.employment_state='active';
 if matches=0 then continue;end if;
 if matches<>1 or selected is null or selected=auth.uid() then raise exception 'HR must confirm the approval position and sign-in account' using errcode='22023';end if;
 if needs_section or candidate.designation_id=200 then
 if not selected=any(result) then result:=array_append(result,selected);end if;
 needs_section:=false;
 end if;
 if candidate.designation_id=200 then needs_ceo:=false;end if;
 exit when not needs_ceo;
 end loop;
 if needs_section or needs_ceo then raise exception 'The required approval position is missing. Contact HR.' using errcode='22023';end if;
 return result;
end $$;
revoke all on function hrms_private.policy_leave_route(uuid,uuid,public.leave_requests,jsonb) from public,anon,authenticated;
CREATE OR REPLACE FUNCTION hrms_private.leave_action(p_action text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_next uuid;v_charge numeric;v_hours text;v_year int;v_routed boolean;v_id uuid;v_req public.leave_requests%rowtype;v_policy public.leave_policies%rowtype;v_open public.leave_openings%rowtype;v_start date;v_end date;v_dates date[];v_manager uuid;v_user uuid;v_count int;v_used numeric;v_type text;v_name text;v_decision text;
begin
 if auth.uid() is null then raise exception 'Sign in required' using errcode='42501';end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' then raise exception 'Invalid request' using errcode='22023';end if;
 if not hrms_private.leave_hr() then v_id=case when p_action='decide' then hrms_private.leave_approval_actor() else hrms_private.leave_actor() end;else select a.employee_id into v_id from public.employee_accounts a join public.employees e on e.id=a.employee_id where a.user_id=auth.uid() and a.is_active and not a.must_change_password and e.employment_state<>'inactive';end if;
 if p_action='read' then update public.work_inbox set read_at=coalesce(read_at,now()) where id=(p_payload->>'id')::uuid and recipient_user_id=auth.uid();return jsonb_build_object('ok',true);end if;
 if v_id is null then raise exception 'An active employee account is required for leave requests or manager decisions' using errcode='42501';end if;
 if p_action='submit' then
  v_type=p_payload->>'leave_type';v_start=(p_payload->>'start_date')::date;v_end=(p_payload->>'end_date')::date;
  if v_type is null or v_type<>all(array['annual','sick','casual','maternity','unpaid','hajj','marriage','paternity','compensatory']) or v_start is null or v_end is null or v_end<v_start or extract(year from (v_start-interval '6 months'))<>extract(year from (v_end-interval '6 months')) or v_end-v_start>366 or nullif(btrim(p_payload->>'reason'),'') is null or length(p_payload->>'reason')>2000 then raise exception 'Enter a leave type, dates within one leave year, and a reason (up to 2000 characters)' using errcode='22023';end if;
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
  if (v_type='compensatory' and v_charge<>1) or (v_type='paternity' and v_charge>3) or (v_type='marriage' and v_charge>6) or (v_type='hajj' and (v_charge>30 or exists(select 1 from public.leave_requests where employee_id=v_id and leave_type='hajj' and status in ('approved','pending')))) then
    raise exception 'Request exceeds the entitlement for this leave type' using errcode='22023';
  end if;
  if v_type='maternity' and v_charge<>84 then raise exception 'Maternity Leave requires 84 consecutive calendar days' using errcode='22023';end if;
  if v_type in ('annual','sick','casual') and v_open.entitlement-v_open.taken-v_used<v_charge then raise exception 'Insufficient available leave balance; pending requests reserve days' using errcode='22023';end if;
  insert into public.leave_requests(employee_id,manager_employee_id,year,leave_type,start_date,end_date,charge_dates,days,reason) values(v_id,v_manager,v_policy.year,v_type,v_start,v_end,v_dates,v_charge,btrim(p_payload->>'reason')) returning * into v_req;
  if v_user=auth.uid() then raise exception 'A requester cannot approve their own leave' using errcode='22023';end if;
  insert into hrms_private.leave_request_route(request_id,policy_routed,approvers) values(v_req.id,true,hrms_private.policy_leave_route(v_id,v_user,v_req,p_payload->'application'));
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
   if exists(select 1 from hrms_private.leave_request_route where request_id=v_req.id and policy_routed) then
    if not exists(select 1 from hrms_private.leave_request_route where request_id=v_req.id and approvers[stage]=auth.uid()) then raise exception 'Only the assigned approver can decide' using errcode='42501'; end if;
   else
   if not exists(select 1 from hrms_private.leave_reporting_links
     where manager_employee_id=v_id and member_employee_id=v_req.employee_id
       and 1=(select count(*) from hrms_private.leave_reporting_links where member_employee_id=v_req.employee_id))
   then raise exception 'Only the current position-derived manager can decide this request' using errcode='42501'; end if;
   end if;
   v_decision=p_payload->>'decision';if v_decision is null or v_decision<>all(array['approved','rejected']) then raise exception 'Choose Approve or Reject' using errcode='22023';end if;
   if v_decision='rejected' and nullif(btrim(p_payload->>'note'),'') is null then raise exception 'Give a reason for rejecting this request' using errcode='22023';end if;
   if length(coalesce(p_payload->>'note',''))>2000 then raise exception 'Decision note must be at most 2000 characters' using errcode='22023';end if;
  end if;
  if v_routed then
   insert into hrms_private.leave_stage_decisions(request_id,stage,approver,decision,note)
   select request_id,stage,auth.uid(),v_decision,btrim(p_payload->>'note')
   from hrms_private.leave_request_route where request_id=v_req.id;
  end if;
  if v_routed and v_decision='approved' and exists(select 1 from hrms_private.leave_request_route where request_id=v_req.id and policy_routed) then
   select approvers[stage+1] into v_next from hrms_private.leave_request_route where request_id=v_req.id;
   if v_next is not null then
    update hrms_private.leave_request_route set stage=stage+1 where request_id=v_req.id;
    update public.work_inbox set completed_at=now() where request_id=v_req.id and kind='leave_request' and completed_at is null;
    perform hrms_private.leave_notify(v_next,'leave_request','Leave approval requested','A leave request is ready for your review.',v_req.id);
    return jsonb_build_object('ok',true);
   end if;
  end if;
  update public.leave_requests set status=v_decision,decision_note=btrim(p_payload->>'note'),decided_by=auth.uid(),decided_at=now() where id=v_req.id;
  update public.work_inbox set completed_at=now() where request_id=v_req.id and kind='leave_request';
  update public.workflow_email_outbox set status='cancelled' where inbox_id in(select id from public.work_inbox where request_id=v_req.id and kind='leave_request') and status in ('waiting_for_setup','pending','failed');
  select user_id into v_user from public.employee_accounts where employee_id=case when p_action='cancel' then v_req.manager_employee_id else v_req.employee_id end and is_active;
  if v_user is not null then perform hrms_private.leave_notify(v_user,'leave_decision','Leave request '||v_decision,'The '||v_req.leave_type||' leave request for '||v_req.start_date||' to '||v_req.end_date||' was '||v_decision||'.'||case when v_decision='rejected' then left(' Reason: '||btrim(p_payload->>'note'),1750) else '' end,v_req.id);end if;

  return jsonb_build_object('ok',true);
 end if;
 raise exception 'Unsupported action' using errcode='22023';
end $function$
;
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
 (r.status='pending' AND (case when not coalesce(route.policy_routed,false) then current_manager.employee_id=v_id else route.approvers[route.stage]=auth.uid() end)) AS can_decide
 from public.leave_requests r join public.employees e on e.id=r.employee_id left join hrms_private.leave_request_route route on route.request_id=r.id
 LEFT JOIN LATERAL (
   SELECT min(l.manager_employee_id::text)::uuid AS employee_id
   FROM hrms_private.leave_reporting_links l
   WHERE l.member_employee_id=r.employee_id
   HAVING count(*)=1
 ) current_manager ON r.status='pending'
 where r.year=p_year and (v_hr or hrms_private.is_leave_partner() or (r.status='pending' and (case when not coalesce(route.policy_routed,false) then current_manager.employee_id=v_id else route.approvers[route.stage]=auth.uid() end))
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
end $function$
;
CREATE OR REPLACE FUNCTION hrms_private.leave_cancel_approved(p_request_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  request public.leave_requests%rowtype;
  reason text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  recipient uuid;
begin
  if not hrms_private.leave_hr() and not hrms_private.is_leave_partner() then
    raise exception 'HR administrator access required' using errcode='42501';
  end if;
  if reason is null or length(reason) not between 1 and 1800 then
    raise exception 'Enter a cancellation reason of up to 1800 characters' using errcode='22023';
  end if;

  select * into request from public.leave_requests where id=p_request_id;
  if not found then
    raise exception 'Leave request not available' using errcode='22023';
  end if;
  -- Match the employee-first lock order used by leave submissions and opening edits.
  perform 1 from public.employee_records where id=request.employee_id for update;
  select * into request from public.leave_requests where id=p_request_id for update;
  if not found or request.status <> 'approved' then
    raise exception 'Only approved leave can be cancelled. Refresh the page.' using errcode='40001';
  end if;

  -- Balances and reports calculate usage from request status. Keep the original decision.
  update public.leave_requests set status='cancelled' where id=request.id;
  insert into public.leave_admin_audit(actor_id, action, details)
  values(auth.uid(), 'cancel_approved', jsonb_build_object(
    'request_id', request.id, 'employee_id', request.employee_id,
    'year', request.year, 'leave_type', request.leave_type, 'days', request.days,
    'reason', reason
  ));

  -- Retain the approval in Inbox history and remove any unsent approval email from the queue.
  update public.workflow_email_outbox q set status='cancelled'
  from public.work_inbox i
  where i.id=q.inbox_id and i.request_id=request.id
    and i.kind in ('leave_request','leave_decision')
    and q.status in ('waiting_for_setup','pending','failed');

  select user_id into recipient from public.employee_accounts where employee_id=request.employee_id;
  if recipient is not null then
    perform hrms_private.leave_notify(recipient, 'leave_decision', 'Approved leave cancelled',
      format('HR cancelled your approved %s leave for %s to %s. Reason: %s',
        request.leave_type, request.start_date, request.end_date, reason), request.id);
  end if;
  return jsonb_build_object('ok', true);
end
$function$
;

