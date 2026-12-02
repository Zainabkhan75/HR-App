create function public.employee_history_sources(target uuid)
returns table(source text, period_from date, period_to date, details jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
 if public.is_hr_admin() is not true then raise exception 'HR administrator required' using errcode='42501'; end if;
 return query
 with payroll as (
 select m.payroll_month::date as month,m.fields as payload from public.monthly_payroll m where m.employee_id=target
 union all
 select legacy.month,legacy.payload from public.employee_details d cross join lateral (values
 (date '2026-09-01',d.payroll_sep_2026),
 (date '2026-08-01',jsonb_build_object('gross_fixed_salary_rs',d.payroll_aug_2026->'payroll_fixed_salary_aug_2026_pkr','payable_salary_rs',d.payroll_aug_2026->'payroll_payable_salary_aug_2026_pkr','fuel_allowance_vehicle_allow',d.payroll_aug_2026->'payroll_fuel_vehicle_allowance_aug_2026_pkr','salary_earned_rs',d.payroll_aug_2026->'payroll_salary_earned_aug_2026_pkr','over_time_incentive_variable_pay',d.payroll_aug_2026->'payroll_overtime_incentive_aug_2026_pkr','total_compensation_rs',d.payroll_aug_2026->'payroll_total_compensation_aug_2026_pkr'))
 ) legacy(month,payload) where d.employee_id=target and not exists(select from public.monthly_payroll m where m.employee_id=target and m.payroll_month=legacy.month)
 ), amounts as (
 select p.month,jsonb_object_agg(k,v) as info from payroll p cross join lateral jsonb_each_text(p.payload) x(k,v)
 where k=any(array['gross_fixed_salary_rs','salary_earned_rs','payable_salary_rs','fuel_allowance_vehicle_allow','total_compensation_rs','over_time_incentive_variable_pay','bonus_others','salary_arrears_others','provident_fund_deductions','deductions_loans_others','lease_instalment_other_deduction','wht_tax_deductions_rs','designation']) and nullif(trim(v),'') is not null group by p.month)
 select 'Monthly payroll (PKR)',month,(month+interval '1 month - 1 day')::date,info from amounts
 union all select 'Organisation snapshot',(b.captured_at at time zone 'Asia/Karachi')::date,(b.captured_at at time zone 'Asia/Karachi')::date,
 jsonb_strip_nulls(jsonb_build_object('Position',p->>'title','Designation as recorded',e->>'designation','Department as recorded',e->>'department','Reporting line as recorded',e->>'reports_to_text'))
 from hrms_private.organisation_assignment_backup b cross join lateral jsonb_array_elements(b.employees) e left join lateral jsonb_array_elements(b.positions) p on p->>'id'=e->>'position_id'
 where e->>'id'=target::text or e->>'employee_no'=(select r.employee_no::text from public.employee_records r where r.id=target);
end $$;
revoke all on function public.employee_history_sources(uuid) from public,anon;
grant execute on function public.employee_history_sources(uuid) to authenticated;