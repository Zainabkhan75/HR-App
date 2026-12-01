alter table public.position_records
  add column archived_at timestamptz,
  add column archived_by uuid,
  add column archive_reason text,
  add constraint position_archive_metadata check (
    (archived_at is null and archived_by is null and archive_reason is null)
    or (archived_at is not null and archived_by is not null and archive_reason is not null)
  );

drop index public.one_reporting_root;
create unique index one_reporting_root on public.position_records(is_reporting_root)
where is_reporting_root and archived_at is null;

create table hrms_private.position_lifecycle_audit (
  id bigint generated always as identity primary key,
  position_id bigint not null references public.position_records(id),
  action text not null check (action in ('archive','restore')),
  actor_id uuid not null,
  acted_at timestamptz not null default clock_timestamp(),
  reason text,
  previous_parent_id bigint,
  reporting_parent_id bigint,
  reporting_root boolean not null
);

alter table hrms_private.position_lifecycle_audit enable row level security;
revoke all on hrms_private.position_lifecycle_audit from public, anon, authenticated;

create or replace view public.positions as
select p.id, p.department_id, p.position_title as title, p.location,
       p.reports_to_position_id, p.designation_id, p.position_code,
       p.archived_at, p.archive_reason, p.is_reporting_root
from public.position_records p;

-- Lock the referenced position while a new active assignment or link is written.
-- Archiving locks the same row before checking for incumbents and direct reports.
create function hrms_private.require_active_position(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare archived timestamptz;
begin
  select p.archived_at into archived from public.position_records p
  where p.id=p_id for share;
  if not found then
    raise exception 'Choose an existing position.' using errcode='23503';
  end if;
  if archived is not null then
    raise exception 'This position is archived. Choose an active position or restore it first.' using errcode='23514';
  end if;
end;
$$;
revoke all on function hrms_private.require_active_position(bigint) from public, anon, authenticated;

create function hrms_private.guard_employee_position_archive()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.position_id is not null and (
    tg_op='INSERT' or new.position_id is distinct from old.position_id
    or (new.employment_state='active' and old.employment_state is distinct from 'active')
  ) then
    perform hrms_private.require_active_position(new.position_id);
  end if;
  return new;
end;
$$;
revoke all on function hrms_private.guard_employee_position_archive() from public, anon, authenticated;
create trigger guard_employee_position_archive before insert or update of position_id, employment_state
on public.employee_records for each row execute function hrms_private.guard_employee_position_archive();

create function hrms_private.guard_position_archive()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='UPDATE' and old.archived_at is not null and new.archived_at is not null then
    raise exception 'Restore this position before editing it.' using errcode='23514';
  end if;
  if new.archived_at is null and new.reports_to_position_id is not null then
    perform hrms_private.require_active_position(new.reports_to_position_id);
  end if;
  return new;
end;
$$;
revoke all on function hrms_private.guard_position_archive() from public, anon, authenticated;
create trigger guard_position_archive before insert or update of reports_to_position_id, archived_at
on public.position_records for each row execute function hrms_private.guard_position_archive();

create function public.archive_organisation_position(p_position_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare seat public.position_records%rowtype; children text; reason text := btrim(p_reason);
begin
  if auth.uid() is null or not coalesce(public.is_hr_admin(),false) then
    raise exception 'HR access required.' using errcode='42501';
  end if;
  if coalesce(length(reason),0) not between 1 and 500 then
    raise exception 'Enter an archive reason of up to 500 characters.' using errcode='22023';
  end if;
  select * into seat from public.position_records where id=p_position_id for update;
  if not found or seat.archived_at is not null then
    raise exception 'Choose a position that is still active.' using errcode='22023';
  end if;
  if exists(select 1 from public.employee_records
            where position_id=p_position_id and employment_state='active') then
    raise exception 'Move active employees to another position before archiving.' using errcode='23514';
  end if;
  select string_agg(coalesce(position_code,id::text)||' · '||position_title, ', ' order by id)
    into children from public.position_records
    where reports_to_position_id=p_position_id and archived_at is null;
  if children is not null then
    raise exception 'Save new reporting lines for these positions first: %',children using errcode='23514';
  end if;
  update public.position_records
  set archived_at=clock_timestamp(), archived_by=auth.uid(), archive_reason=reason
  where id=p_position_id;
  insert into hrms_private.position_lifecycle_audit
    (position_id,action,actor_id,reason,previous_parent_id,reporting_parent_id,reporting_root)
  values (seat.id,'archive',auth.uid(),reason,seat.reports_to_position_id,seat.reports_to_position_id,seat.is_reporting_root);
end;
$$;

create function public.restore_organisation_position(
  p_position_id bigint, p_parent_id bigint, p_is_reporting_root boolean
)
returns void language plpgsql security definer set search_path = '' as $$
declare seat public.position_records%rowtype;
begin
  if auth.uid() is null or not coalesce(public.is_hr_admin(),false) then
    raise exception 'HR access required.' using errcode='42501';
  end if;
  if p_is_reporting_root is null or p_is_reporting_root is distinct from (p_parent_id is null)
    or p_parent_id=p_position_id then
    raise exception 'Choose an active reporting parent or confirm this is a top-level position.' using errcode='22023';
  end if;
  select * into seat from public.position_records where id=p_position_id for update;
  if not found or seat.archived_at is null then
    raise exception 'Choose a position that is still archived.' using errcode='22023';
  end if;
  if p_is_reporting_root and exists(select 1 from public.position_records
    where is_reporting_root and archived_at is null) then
    raise exception 'The organisation already has an active top-level position. Choose a reporting parent.' using errcode='23514';
  end if;
  update public.position_records
  set archived_at=null, archived_by=null, archive_reason=null,
      reports_to_position_id=p_parent_id, is_reporting_root=p_is_reporting_root
  where id=p_position_id;
  insert into hrms_private.position_lifecycle_audit
    (position_id,action,actor_id,previous_parent_id,reporting_parent_id,reporting_root)
  values (seat.id,'restore',auth.uid(),seat.reports_to_position_id,p_parent_id,p_is_reporting_root);
end;
$$;

revoke all on function public.archive_organisation_position(bigint,text) from public, anon;
revoke all on function public.restore_organisation_position(bigint,bigint,boolean) from public, anon;
grant execute on function public.archive_organisation_position(bigint,text) to authenticated;
grant execute on function public.restore_organisation_position(bigint,bigint,boolean) to authenticated;

CREATE OR REPLACE FUNCTION public.my_team_hierarchy()
 RETURNS TABLE(position_id bigint, parent_id bigint, depth integer, position_title text, employee_no text, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with recursive branch(id,parent_id,depth,path) as (
 select p.id,p.reports_to_position_id,1,array[e.position_id,p.id]
 from public.employee_accounts a join public.employee_records e on e.id=a.employee_id
 join public.position_records p on p.reports_to_position_id=e.position_id and p.id<>e.position_id and p.archived_at is null
 where a.user_id=auth.uid() and a.is_active and not a.must_change_password and e.employment_state='active'
 union all
 select p.id,b.id,b.depth+1,b.path||p.id
 from branch b join public.position_records p on p.reports_to_position_id=b.id
 where not p.id=any(b.path) and p.archived_at is null
 )
 select b.id,b.parent_id,b.depth,p.position_title,m.employee_no::text,m.full_name::text
 from branch b join public.position_records p on p.id=b.id
 left join public.employee_records m on m.position_id=b.id and m.employment_state='active'
 order by p.position_title,b.id,m.full_name,m.employee_no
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
 join public.position_records child on child.archived_at is null and exists (
   select 1 from hrms_private.position_reporting_contacts c
   where c.seat_id=child.id and c.manager_id=holder.id
 )
 left join public.employee_records member on member.position_id=child.id and member.employment_state='active'
 where account.user_id=auth.uid() and account.is_active and not account.must_change_password and holder.employment_state='active'
 order by child.position_title,child.id,member.employee_no
$function$;

CREATE OR REPLACE FUNCTION public.my_team_hierarchy_details()
 RETURNS TABLE(position_id bigint, parent_id bigint, depth integer, position_code text, designation_id bigint, designation_title text, position_title text, employee_no text, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with recursive branch(id,parent_id,depth,path) as (
 select p.id,p.reports_to_position_id,1,array[e.position_id,p.id]
 from public.employee_accounts a join public.employee_records e on e.id=a.employee_id
 join public.position_records p on p.reports_to_position_id=e.position_id and p.id<>e.position_id and p.archived_at is null
 where a.user_id=auth.uid() and a.is_active and not a.must_change_password and e.employment_state='active'
 union all
 select p.id,b.id,b.depth+1,b.path||p.id
 from branch b join public.position_records p on p.reports_to_position_id=b.id
 where not p.id=any(b.path) and p.archived_at is null
 )
 select b.id,b.parent_id,b.depth,p.position_code,p.designation_id,d.title,p.position_title,m.employee_no::text,m.full_name::text
 from branch b join public.position_records p on p.id=b.id
 left join public.designations d on d.id=p.designation_id
 left join public.employee_records m on m.position_id=b.id and m.employment_state='active'
 order by p.position_title,b.id,m.full_name,m.employee_no
$function$;
