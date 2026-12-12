CREATE OR REPLACE FUNCTION hrms_private.leave_confirmation_date(p_employee uuid)
RETURNS date
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
 v_profile jsonb;
 v_confirmation_text text;
 v_joining_text text;
 v_probation_text text;
 v_parts text[];
 v_first integer;
 v_second integer;
 v_day integer;
 v_month integer;
 v_year integer;
 v_months integer;
 v_confirmation date;
 v_joining date;
BEGIN
 IF p_employee IS NULL THEN
  RETURN NULL;
 END IF;

 IF NOT public.is_hr_admin() AND NOT EXISTS (
  SELECT 1
  FROM public.employee_accounts a
  WHERE a.employee_id = p_employee
   AND a.user_id = auth.uid()
   AND a.is_active
   AND NOT a.must_change_password
 ) THEN
  RAISE EXCEPTION 'Employee confirmation details are not available'
   USING errcode = '42501';
 END IF;

 SELECT d.profile INTO v_profile
 FROM public.employee_details d
 WHERE d.employee_id = p_employee;

 IF v_profile IS NULL THEN
  RETURN NULL;
 END IF;

 v_confirmation_text := NULLIF(BTRIM(v_profile->>'offer_date'), '');
 IF v_confirmation_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
  BEGIN
   v_confirmation := v_confirmation_text::date;
   RETURN v_confirmation;
  EXCEPTION WHEN OTHERS THEN
   NULL;
  END;
 END IF;

 v_parts := REGEXP_MATCH(v_confirmation_text, '^([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})$');
 IF v_parts IS NOT NULL THEN
  v_first := v_parts[1]::integer;
  v_second := v_parts[2]::integer;
  v_year := v_parts[3]::integer;
  IF v_second > 12 AND v_first <= 12 THEN
   v_month := v_first;
   v_day := v_second;
  ELSE
   v_day := v_first;
   v_month := v_second;
  END IF;
  BEGIN
   RETURN MAKE_DATE(v_year, v_month, v_day);
  EXCEPTION WHEN OTHERS THEN
   NULL;
  END;
 END IF;

 v_joining_text := NULLIF(BTRIM(v_profile->>'date_of_joining'), '');
 IF v_joining_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
  BEGIN
   v_joining := v_joining_text::date;
  EXCEPTION WHEN OTHERS THEN
   v_joining := NULL;
  END;
 ELSE
  v_parts := REGEXP_MATCH(v_joining_text, '^([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})$');
  IF v_parts IS NOT NULL THEN
   v_first := v_parts[1]::integer;
   v_second := v_parts[2]::integer;
   v_year := v_parts[3]::integer;
   IF v_second > 12 AND v_first <= 12 THEN
    v_month := v_first;
    v_day := v_second;
   ELSE
    v_day := v_first;
    v_month := v_second;
   END IF;
   BEGIN
    v_joining := MAKE_DATE(v_year, v_month, v_day);
   EXCEPTION WHEN OTHERS THEN
    v_joining := NULL;
   END;
  END IF;
 END IF;

 v_probation_text := LOWER(NULLIF(BTRIM(v_profile->>'probation'), ''));
 v_probation_text := REPLACE(v_probation_text, ' months', '');
 v_probation_text := REPLACE(v_probation_text, ' month', '');
 IF v_joining IS NULL OR v_probation_text NOT IN ('0', '1', '2', '3', '4', '5', '6') THEN
  RETURN NULL;
 END IF;

 v_months := v_probation_text::integer;
 RETURN (v_joining + MAKE_INTERVAL(months => v_months))::date;
END
$function$;

REVOKE ALL ON FUNCTION hrms_private.leave_confirmation_date(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION hrms_private.leave_confirmation_date(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION hrms_private.policy_leave_route(emp uuid, manager_user uuid, req public.leave_requests, form jsonb)
RETURNS uuid[]
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
 result uuid[] := ARRAY[manager_user];
 special text := COALESCE(form->>'policy_case', 'ordinary');
 confirmation date;
 on_probation boolean;
 needs_ceo boolean;
 needs_section boolean;
 candidate record;
 selected uuid;
 matches integer;
BEGIN
 IF special NOT IN ('ordinary', 'combined', 'notice', 'compensatory', 'management', 'exception') THEN
  RAISE EXCEPTION 'Choose a valid policy case' USING errcode = '22023';
 END IF;

 confirmation := hrms_private.leave_confirmation_date(emp);
 IF confirmation IS NULL THEN
  RAISE EXCEPTION 'HR must record a valid Date of Confirmation before leave can be submitted'
   USING errcode = '22023';
 END IF;
 on_probation := req.start_date < confirmation;

 needs_ceo := req.leave_type = 'hajj'
  OR special IN ('management', 'exception')
  OR (on_probation AND (req.leave_type = 'annual' OR req.days > 5))
  OR (req.leave_type = 'unpaid' AND req.days > 15);
 needs_section := req.leave_type = 'compensatory'
  OR needs_ceo
  OR special IN ('combined', 'notice', 'compensatory')
  OR req.leave_type = 'unpaid';

 IF NOT needs_section THEN
  RETURN result;
 END IF;

 FOR candidate IN
  WITH RECURSIVE chain AS (
   SELECT p.id, p.reports_to_position_id, p.designation_id, ARRAY[p.id] seen, 0 depth
   FROM public.employees e
   JOIN public.position_records p ON p.id = e.position_id
   WHERE e.id = emp
   UNION ALL
   SELECT p.id, p.reports_to_position_id, p.designation_id, c.seen || p.id, c.depth + 1
   FROM chain c
   JOIN public.position_records p ON p.id = c.reports_to_position_id
   WHERE NOT p.id = ANY(c.seen)
    AND p.archived_at IS NULL
  )
  SELECT * FROM chain
  WHERE depth > 0
   AND designation_id IN (204, 200)
  ORDER BY depth
 LOOP
  SELECT COUNT(*), MIN(a.user_id::text)::uuid
  INTO matches, selected
  FROM public.employees e
  LEFT JOIN public.employee_accounts a
   ON a.employee_id = e.id
   AND a.is_active
  WHERE e.position_id = candidate.id
   AND e.employment_state = 'active';

  IF matches = 0 THEN
   CONTINUE;
  END IF;
  IF matches <> 1 OR selected IS NULL OR selected = auth.uid() THEN
   RAISE EXCEPTION 'HR must confirm the approval position and sign-in account'
    USING errcode = '22023';
  END IF;

  IF needs_section OR candidate.designation_id = 200 THEN
   IF NOT selected = ANY(result) THEN
    result := ARRAY_APPEND(result, selected);
   END IF;
   needs_section := FALSE;
  END IF;

  IF candidate.designation_id = 200 THEN
   needs_ceo := FALSE;
  END IF;
  EXIT WHEN NOT needs_ceo;
 END LOOP;

 IF needs_section OR needs_ceo THEN
  RAISE EXCEPTION 'The required approval position is missing. Contact HR.'
   USING errcode = '22023';
 END IF;

 RETURN result;
END
$function$;

REVOKE ALL ON FUNCTION hrms_private.policy_leave_route(uuid, uuid, public.leave_requests, jsonb)
 FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.leave_workspace(p_year integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
 v_result jsonb;
 v_employee uuid;
BEGIN
 IF NOT public.is_hr_admin()
  AND NOT hrms_private.is_leave_partner()
  AND NOT hrms_private.leave_pilot_access(false)
  AND NOT hrms_private.leave_applications_open() THEN
  RAISE EXCEPTION 'Leave and Inbox are coming in Phase 2' USING errcode = '42501';
 END IF;

 v_result := hrms_private.leave_workspace(p_year);
 v_employee := NULLIF(v_result->>'employee_id', '')::uuid;
 RETURN v_result || jsonb_build_object(
  'is_leave_partner', hrms_private.is_leave_partner(),
  'pilot_applicant', hrms_private.leave_applications_open(),
  'confirmation_date', hrms_private.leave_confirmation_date(v_employee)
 );
END
$function$;
 THEN
  RETURN NULL;
 END IF;

 v_months := LEFT(v_probation_text, 1)::integer;
 RETURN (v_joining + MAKE_INTERVAL(months => v_months))::date;
END
$function$;

REVOKE ALL ON FUNCTION hrms_private.leave_confirmation_date(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION hrms_private.leave_confirmation_date(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION hrms_private.policy_leave_route(emp uuid, manager_user uuid, req public.leave_requests, form jsonb)
RETURNS uuid[]
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
 result uuid[] := ARRAY[manager_user];
 special text := COALESCE(form->>'policy_case', 'ordinary');
 confirmation date;
 on_probation boolean;
 needs_ceo boolean;
 needs_section boolean;
 candidate record;
 selected uuid;
 matches integer;
BEGIN
 IF special NOT IN ('ordinary', 'combined', 'notice', 'compensatory', 'management', 'exception') THEN
  RAISE EXCEPTION 'Choose a valid policy case' USING errcode = '22023';
 END IF;

 confirmation := hrms_private.leave_confirmation_date(emp);
 IF confirmation IS NULL THEN
  RAISE EXCEPTION 'HR must record a valid Date of Confirmation before leave can be submitted'
   USING errcode = '22023';
 END IF;
 on_probation := req.start_date < confirmation;

 needs_ceo := req.leave_type = 'hajj'
  OR special IN ('management', 'exception')
  OR (on_probation AND (req.leave_type = 'annual' OR req.days > 5))
  OR (req.leave_type = 'unpaid' AND req.days > 15);
 needs_section := req.leave_type = 'compensatory'
  OR needs_ceo
  OR special IN ('combined', 'notice', 'compensatory')
  OR req.leave_type = 'unpaid';

 IF NOT needs_section THEN
  RETURN result;
 END IF;

 FOR candidate IN
  WITH RECURSIVE chain AS (
   SELECT p.id, p.reports_to_position_id, p.designation_id, ARRAY[p.id] seen, 0 depth
   FROM public.employees e
   JOIN public.position_records p ON p.id = e.position_id
   WHERE e.id = emp
   UNION ALL
   SELECT p.id, p.reports_to_position_id, p.designation_id, c.seen || p.id, c.depth + 1
   FROM chain c
   JOIN public.position_records p ON p.id = c.reports_to_position_id
   WHERE NOT p.id = ANY(c.seen)
    AND p.archived_at IS NULL
  )
  SELECT * FROM chain
  WHERE depth > 0
   AND designation_id IN (204, 200)
  ORDER BY depth
 LOOP
  SELECT COUNT(*), MIN(a.user_id::text)::uuid
  INTO matches, selected
  FROM public.employees e
  LEFT JOIN public.employee_accounts a
   ON a.employee_id = e.id
   AND a.is_active
  WHERE e.position_id = candidate.id
   AND e.employment_state = 'active';

  IF matches = 0 THEN
   CONTINUE;
  END IF;
  IF matches <> 1 OR selected IS NULL OR selected = auth.uid() THEN
   RAISE EXCEPTION 'HR must confirm the approval position and sign-in account'
    USING errcode = '22023';
  END IF;

  IF needs_section OR candidate.designation_id = 200 THEN
   IF NOT selected = ANY(result) THEN
    result := ARRAY_APPEND(result, selected);
   END IF;
   needs_section := FALSE;
  END IF;

  IF candidate.designation_id = 200 THEN
   needs_ceo := FALSE;
  END IF;
  EXIT WHEN NOT needs_ceo;
 END LOOP;

 IF needs_section OR needs_ceo THEN
  RAISE EXCEPTION 'The required approval position is missing. Contact HR.'
   USING errcode = '22023';
 END IF;

 RETURN result;
END
$function$;

REVOKE ALL ON FUNCTION hrms_private.policy_leave_route(uuid, uuid, public.leave_requests, jsonb)
 FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.leave_workspace(p_year integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
 v_result jsonb;
 v_employee uuid;
BEGIN
 IF NOT public.is_hr_admin()
  AND NOT hrms_private.is_leave_partner()
  AND NOT hrms_private.leave_pilot_access(false)
  AND NOT hrms_private.leave_applications_open() THEN
  RAISE EXCEPTION 'Leave and Inbox are coming in Phase 2' USING errcode = '42501';
 END IF;

 v_result := hrms_private.leave_workspace(p_year);
 v_employee := NULLIF(v_result->>'employee_id', '')::uuid;
 RETURN v_result || jsonb_build_object(
  'is_leave_partner', hrms_private.is_leave_partner(),
  'pilot_applicant', hrms_private.leave_applications_open(),
  'confirmation_date', hrms_private.leave_confirmation_date(v_employee)
 );
END
$function$;
