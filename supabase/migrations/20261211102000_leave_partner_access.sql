CREATE OR REPLACE FUNCTION public.leave_workspace(p_year integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
 if not public.is_hr_admin() and not hrms_private.is_leave_partner() and not hrms_private.leave_pilot_access(false) and not hrms_private.leave_applications_open() then
  raise exception 'Leave and Inbox are coming in Phase 2' using errcode='42501';
 end if;
 return hrms_private.leave_workspace(p_year) || jsonb_build_object('is_leave_partner',hrms_private.is_leave_partner(),'pilot_applicant',hrms_private.leave_applications_open());
end $function$
;
CREATE OR REPLACE FUNCTION public.leave_action(p_action text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if p_action='submit' then
    return hrms_private.submit_leave_application(p_payload);
  end if;
  if p_action in ('read','complete') then
    return hrms_private.leave_action(p_action,p_payload);
  end if;
  if p_action='cancel' and not hrms_private.leave_pilot_access(true) then
    raise exception 'Leave applications are restricted to pilot applicants' using errcode='42501';
  end if;
  if not public.is_hr_admin() and not hrms_private.is_leave_partner() and not hrms_private.leave_pilot_access(false) then
    raise exception 'Leave access is restricted to pilot participants' using errcode='42501';
  end if;
  return hrms_private.leave_action(p_action,p_payload);
end;
$function$
;
create function public.hr_reject_pending_leave(p_request_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare req public.leave_requests%rowtype; recipient uuid;
begin
 if not hrms_private.is_leave_partner() then raise exception 'HR Partner access required' using errcode='42501';end if;
 if length(btrim(coalesce(p_reason,''))) not between 1 and 1800 then raise exception 'Enter a reason' using errcode='22023';end if;
 select * into strict req from public.leave_requests where id=p_request_id for update;
 if req.status<>'pending' then raise exception 'Refresh the request before continuing' using errcode='40001';end if;
 select user_id into recipient from public.employee_accounts where employee_id=req.employee_id and is_active;
 if recipient=auth.uid() then raise exception 'You cannot decide your own request' using errcode='42501';end if;
 update public.leave_requests set status='rejected',decision_note=btrim(p_reason),decided_at=now(),decided_by=auth.uid() where id=req.id;
 update public.work_inbox set completed_at=now() where request_id=req.id and kind='leave_request' and completed_at is null;
 update public.workflow_email_outbox set status='cancelled' where inbox_id in(select id from public.work_inbox where request_id=req.id and kind='leave_request') and status in ('pending','failed','waiting_for_setup');
 insert into public.leave_admin_audit(actor_id,action,details) values(auth.uid(),'reject_pending',jsonb_build_object('request_id',req.id,'reason',btrim(p_reason)));
 if recipient is not null then perform hrms_private.leave_notify(recipient,'leave_decision','Leave rejected by HR Partner',btrim(p_reason),req.id);end if;
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.hr_reject_pending_leave(uuid,text) from public,anon;
grant execute on function public.hr_reject_pending_leave(uuid,text) to authenticated;
