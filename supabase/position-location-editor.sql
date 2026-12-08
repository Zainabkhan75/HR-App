create or replace function public.update_organisation_position_with_location(p_position_id bigint,p_title text,p_department_id bigint,p_designation_id bigint,p_reports_to_position_id bigint,p_location text)
returns bigint language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(public.is_hr_admin(),false) then
  raise exception 'HR access required' using errcode='42501';
 end if;
 perform public.update_organisation_position(p_position_id,p_title,p_department_id,p_designation_id,p_reports_to_position_id);
 update public.position_records set location=nullif(btrim(p_location),'') where id=p_position_id;
 return p_position_id;
end;
$$;
revoke all on function public.update_organisation_position_with_location(bigint,text,bigint,bigint,bigint,text) from public,anon;
grant execute on function public.update_organisation_position_with_location(bigint,text,bigint,bigint,bigint,text) to authenticated;