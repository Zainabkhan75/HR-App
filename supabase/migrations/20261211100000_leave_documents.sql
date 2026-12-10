create table hrms_private.leave_documents (
 request_id uuid not null references public.leave_requests(id) on delete cascade,
 ordinal smallint not null check (ordinal between 1 and 3),
 filename text not null check(length(filename) between 1 and 240),
 media_type text not null check(media_type in ('application/pdf','image/png','image/jpeg')),
 contents bytea not null check(octet_length(contents) between 1 and 2097152),
 primary key(request_id,ordinal)
);
revoke all on hrms_private.leave_documents from public,anon,authenticated;
create function hrms_private.save_leave_documents(request uuid,docs jsonb) returns void
language plpgsql set search_path=pg_catalog as $$
declare doc jsonb; bytes bytea; idx integer:=0; mime text;
begin
 if jsonb_typeof(docs)<>'array' or jsonb_array_length(docs)>3 then raise exception 'Choose up to three documents' using errcode='22023';end if;
 for doc in select value from jsonb_array_elements(docs) loop
  idx:=idx+1;
  if length(doc->>'content')>2796204 then raise exception 'Maximum document size is 2 MB' using errcode='22023';end if;
  bytes:=decode(doc->>'content','base64'); mime:=doc->>'type';
  if not coalesce(case mime when 'application/pdf' then substring(bytes from 1 for 5)=decode('255044462d','hex')
    when 'image/jpeg' then substring(bytes from 1 for 3)=decode('ffd8ff','hex')
    when 'image/png' then substring(bytes from 1 for 8)=decode('89504e470d0a1a0a','hex') else false end,false)
  then raise exception 'Upload a PDF, JPG or PNG document' using errcode='22023';end if;
  insert into hrms_private.leave_documents values(request,idx,doc->>'name',mime,bytes);
 end loop;
end $$;
revoke all on function hrms_private.save_leave_documents(uuid,jsonb) from public,anon,authenticated;
create function public.read_leave_documents(p_request uuid) returns table(filename text,media_type text,content text)
language sql stable security definer set search_path=pg_catalog as $$
 select d.filename,d.media_type,encode(d.contents,'base64')
 from hrms_private.leave_documents d join public.leave_requests r on r.id=d.request_id
 where r.id=p_request and exists (
 select 1 from public.employee_accounts a join public.employees e on e.id=a.employee_id
 where a.user_id=auth.uid() and a.is_active and not a.must_change_password and e.employment_state='active'
 and (e.id=r.employee_id or e.position_id=105 or hrms_private.leave_hr()
 or exists(select 1 from hrms_private.leave_request_route t where t.request_id=r.id and a.user_id=any(t.approvers))))
 order by d.ordinal
$$;
revoke all on function public.read_leave_documents(uuid) from public,anon;
grant execute on function public.read_leave_documents(uuid) to authenticated;
do $$
declare body text:=pg_get_functiondef('hrms_private.submit_leave_application(jsonb)'::regprocedure);
begin
 if strpos(body,'return v_result;')=0 then raise exception 'Unexpected submit handler';end if;
 execute replace(body,'return v_result;', 'perform hrms_private.save_leave_documents((v_result->>''id'')::uuid,coalesce(p_payload->''supporting_documents'',''[]''::jsonb)); return v_result;');
end $$;
