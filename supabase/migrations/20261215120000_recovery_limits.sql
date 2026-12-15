create table public.recovery_limits (
 key text primary key, window_start timestamptz not null, attempts integer not null
);
alter table public.recovery_limits enable row level security;
revoke all on public.recovery_limits from public, anon, authenticated;
grant select, insert, update, delete on public.recovery_limits to service_role;
create function public.consume_recovery_limit(p_key text,p_max integer,p_seconds integer)
returns boolean language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
 insert into public.recovery_limits(key,window_start,attempts) values(p_key,now(),1)
 on conflict(key) do update set
 attempts=case when public.recovery_limits.window_start < now()-make_interval(secs=>p_seconds) then 1 else public.recovery_limits.attempts+1 end,
 window_start=case when public.recovery_limits.window_start < now()-make_interval(secs=>p_seconds) then now() else public.recovery_limits.window_start end
 returning attempts into n;
 return n<=p_max;
end $$;
revoke all on function public.consume_recovery_limit(text,integer,integer) from public,anon,authenticated;
grant execute on function public.consume_recovery_limit(text,integer,integer) to service_role;