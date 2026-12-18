begin;
alter table public.employee_family_details
 drop constraint employee_family_details_marital_status_check,
 add constraint employee_family_details_marital_status_check
 check (marital_status in ('Single','Married','Divorced','Widowed'));

-- Keep the installed permission checks, locks, audit and optimistic concurrency logic.
do $migration$
declare
 definition text;
 old_save text := $old$ if p_marital_status='Married' then
  saved:=hrms_private.save_family_details(employee,p_spouse,p_children,p_expected_updated_at);
 else
  -- Existing dependants remain available if the marital status is corrected later.
  if family.employee_id is null then
   insert into public.employee_family_details(employee_id,spouse,children) values(employee,null,'[]'::jsonb);
  end if;
 end if;
$old$;
 old_bulk text := $old$  if jsonb_array_length(coalesce(item->'family','[]'::jsonb))>0 then
   if exists(select 1 from public.employee_family_details where employee_id=employee.id and marital_status='Single') then
    raise exception 'Select Married before adding family members';
   end if;
   update public.employee_family_details set marital_status='Married' where employee_id=employee.id and marital_status is null;
  end if;
$old$;
begin
 definition:=pg_get_functiondef('public.save_family_with_marital_status(uuid,text,jsonb,jsonb,timestamptz)'::regprocedure);
 if strpos(definition,old_save)=0 or strpos(definition,$pair$('Single','Married')$pair$)=0 then
  raise exception 'Unexpected family save definition';
 end if;
 definition:=replace(definition,$pair$('Single','Married')$pair$,$all$('Single','Married','Divorced','Widowed')$all$);
 definition:=replace(definition,'Choose Single or Married','Choose a valid marital status');
 execute replace(definition,old_save,$new$ if p_marital_status='Single' then
  p_spouse:=family.spouse;
 end if;
 if family.employee_id is null or family.spouse is distinct from p_spouse or family.children is distinct from p_children then
  saved:=hrms_private.save_family_details(employee,p_spouse,p_children,p_expected_updated_at);
 end if;
$new$);
 definition:=pg_get_functiondef('public.apply_complete_employee_bulk_upload(jsonb,uuid,text)'::regprocedure);
 if strpos(definition,old_bulk)=0 or strpos(definition,$pair$('Single','Married')$pair$)=0 then
  raise exception 'Unexpected family upload definition';
 end if;
 definition:=replace(definition,$pair$('Single','Married')$pair$,$all$('Single','Married','Divorced','Widowed')$all$);
 execute replace(definition,old_bulk,$new$  if exists(select 1 from jsonb_array_elements(item->'family') as members(member)
            where lower(member->>'type')='spouse')
     and exists(select 1 from public.employee_family_details where employee_id=employee.id and marital_status='Single') then
   raise exception 'Spouse edits are unavailable for Single employees';
  end if;
$new$);
end;
$migration$;
commit;
