CREATE OR REPLACE FUNCTION hrms_private.submit_leave_application(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v_form jsonb:=p_payload->'application';
 v_result jsonb;
 v_confirmation date;
 v_start date;
begin
 if not hrms_private.leave_applications_open() then
  raise exception 'An active employee account with password setup complete is required for leave' using errcode='42501';
 end if;
 if v_form->'declaration' is distinct from 'true'::jsonb
    or coalesce(length(btrim(v_form->>'signature')),0) not between 1 and 150
    or coalesce(length(btrim(v_form->>'contact')),0) not between 1 and 80
    or coalesce(length(v_form->>'handover'),0)>150
    or coalesce(length(v_form->>'short_leave_time'),0)>80
    or coalesce(length(v_form->>'other_document'),0)>200
    or (p_payload->>'hours' is not null and nullif(btrim(v_form->>'short_leave_time'),'') is null)
    or (p_payload->>'leave_type'='maternity' and nullif(v_form->>'childbirth','') is null) then
  raise exception 'Complete the employee details, leave details and signed declaration' using errcode='22023';
 end if;
 v_result:=hrms_private.leave_action('submit',p_payload);
 select hrms_private.leave_confirmation_date(r.employee_id), r.start_date
 into strict v_confirmation, v_start
 from public.leave_requests r where r.id=(v_result->>'id')::uuid;
 if v_confirmation is null then
  raise exception 'HR must record a valid Date of Confirmation before leave can be submitted' using errcode='22023';
 end if;
 insert into hrms_private.leave_application_forms(request_id,details)
 values((v_result->>'id')::uuid,jsonb_build_object(
  'declaration',true,'signature',btrim(v_form->>'signature'),'on_probation',case when v_start < v_confirmation then 'yes' else 'no' end,
  'contact',btrim(v_form->>'contact'),'handover',btrim(v_form->>'handover'),
  'short_leave_time',case when p_payload->>'hours' is not null then btrim(v_form->>'short_leave_time') end,
  'childbirth',case when p_payload->>'leave_type'='maternity' then (v_form->>'childbirth')::date end,
  'medical_certificate',v_form->'medical_certificate'='true'::jsonb,
  'other_document',btrim(v_form->>'other_document')
 ));
 perform hrms_private.save_leave_documents((v_result->>'id')::uuid,coalesce(p_payload->'supporting_documents','[]'::jsonb)); return v_result;
end $function$
;
