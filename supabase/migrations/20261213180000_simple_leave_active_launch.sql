CREATE OR REPLACE FUNCTION hrms_private.leave_applications_open()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.employee_accounts a
    JOIN public.employees e ON e.id = a.employee_id
    WHERE a.user_id = auth.uid()
      AND a.is_active
      AND NOT a.must_change_password
      AND e.employment_state = 'active'
  )
$function$;

DO $migration$
DECLARE
  v_hr_user uuid;
  v_hr_count integer;
  v_record record;
  v_parts text[];
  v_first integer;
  v_second integer;
  v_day integer;
  v_month integer;
  v_year integer;
  v_joining date;
  v_annual integer;
  v_rows integer;
  v_annual_added integer := 0;
  v_sick_added integer := 0;
  v_casual_added integer := 0;
  v_annual_skipped integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.leave_policies WHERE year = 2026) THEN
    RAISE EXCEPTION 'FY 2026-27 leave policy must be configured before opening balances are added';
  END IF;

  SELECT count(DISTINCT a.user_id), min(a.user_id::text)::uuid
  INTO v_hr_count, v_hr_user
  FROM public.employees e
  JOIN public.employee_accounts a ON a.employee_id = e.id
  JOIN public.user_roles r ON r.user_id = a.user_id AND r.role = 'hr_admin'
  WHERE e.employee_no = '200023'
    AND a.is_active;

  IF v_hr_count <> 1 OR v_hr_user IS NULL THEN
    RAISE EXCEPTION 'Could not resolve the authorized HR Admin account for the opening-balance audit';
  END IF;

  FOR v_record IN
    SELECT e.id, d.profile->>'date_of_joining' AS joining_text
    FROM public.employees e
    LEFT JOIN public.employee_details d ON d.employee_id = e.id
    WHERE e.employment_state = 'active'
  LOOP
    v_joining := NULL;
    v_annual := NULL;

    IF v_record.joining_text ~ '^\d{4}-\d{2}-\d{2}$' THEN
      BEGIN
        v_joining := v_record.joining_text::date;
      EXCEPTION WHEN OTHERS THEN
        v_joining := NULL;
      END;
    ELSE
      v_parts := regexp_match(v_record.joining_text, '^([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})$');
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
          v_joining := make_date(v_year, v_month, v_day);
        EXCEPTION WHEN OTHERS THEN
          v_joining := NULL;
        END;
      END IF;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.leave_openings
      WHERE employee_id = v_record.id AND year = 2026 AND leave_type = 'casual'
    ) THEN
      INSERT INTO public.leave_openings(employee_id, year, leave_type, entitlement, taken, confirmed_by, confirmed_at)
      VALUES (v_record.id, 2026, 'casual', 10, 0, v_hr_user, now())
      ON CONFLICT (employee_id, year, leave_type) DO NOTHING;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_casual_added := v_casual_added + v_rows;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.leave_openings
      WHERE employee_id = v_record.id AND year = 2026 AND leave_type = 'sick'
    ) THEN
      INSERT INTO public.leave_openings(employee_id, year, leave_type, entitlement, taken, confirmed_by, confirmed_at)
      VALUES (v_record.id, 2026, 'sick', 8, 0, v_hr_user, now())
      ON CONFLICT (employee_id, year, leave_type) DO NOTHING;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_sick_added := v_sick_added + v_rows;
    END IF;

    IF v_joining IS NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.leave_openings
        WHERE employee_id = v_record.id AND year = 2026 AND leave_type = 'annual'
      ) THEN
        v_annual_skipped := v_annual_skipped + 1;
      END IF;
      CONTINUE;
    END IF;

    IF v_joining < DATE '2026-07-01' THEN
      v_annual := 15;
    ELSIF v_joining < DATE '2027-07-01' THEN
      v_annual := CEIL(
        15::numeric
        * (DATE '2027-07-01' - GREATEST(DATE '2026-07-01', v_joining))::numeric
        / (DATE '2027-07-01' - DATE '2026-07-01')::numeric
      )::integer;
    ELSE
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.leave_openings
      WHERE employee_id = v_record.id AND year = 2026 AND leave_type = 'annual'
    ) THEN
      INSERT INTO public.leave_openings(employee_id, year, leave_type, entitlement, taken, confirmed_by, confirmed_at)
      VALUES (v_record.id, 2026, 'annual', v_annual, 0, v_hr_user, now())
      ON CONFLICT (employee_id, year, leave_type) DO NOTHING;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_annual_added := v_annual_added + v_rows;
    END IF;
  END LOOP;

  INSERT INTO public.leave_admin_audit(actor_id, action, details)
  VALUES (
    v_hr_user,
    'opening',
    jsonb_build_object(
      'year', 2026,
      'source', 'User-authorized default opening balances for active employees',
      'annual_rule', '15 days before 2026-07-01; otherwise prorated from joining date to 2027-07-01 and rounded up',
      'sick_default', 8,
      'casual_default', 10,
      'taken_default', 0,
      'annual_rows_added', v_annual_added,
      'sick_rows_added', v_sick_added,
      'casual_rows_added', v_casual_added,
      'annual_rows_skipped_missing_joining_date', v_annual_skipped
    )
  );
END
$migration$;
