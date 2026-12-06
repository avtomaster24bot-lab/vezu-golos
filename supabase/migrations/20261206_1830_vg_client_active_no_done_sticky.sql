-- v51: vg_client_active returns only truly active jobs (open/taken/delivered).
-- A recently completed unrated job is offered once via the "rate" field,
-- and only if the same device has not created a later request.
-- Cancelled, expired, rated, and superseded jobs never come back as "active".

create or replace function public.vg_client_active(p_dev text)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'extensions', 'public', 'vg_private'
as $function$
declare
  rid uuid;
  rate_id uuid;
  live jsonb;
  rate jsonb;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  perform vg_private.settle_delivered();

  select id into rid from public.vg_requests
   where dev_hash = vg_private.sha(p_dev)
     and status in ('open', 'taken', 'delivered')
     and not (status = 'open' and created_at <= now() - interval '24 hours')
   order by case status
              when 'taken' then 0
              when 'delivered' then 1
              when 'open' then 2
            end, created_at desc
   limit 1;

  if rid is null then
    select r.id into rate_id
      from public.vg_requests r
     where r.dev_hash = vg_private.sha(p_dev)
       and r.status = 'done'
       and r.rating is null
       and coalesce(r.done_at, r.created_at) > now() - interval '24 hours'
       and not exists (
         select 1 from public.vg_requests later
          where later.dev_hash = r.dev_hash
            and later.id <> r.id
            and later.created_at > coalesce(r.done_at, r.created_at)
       )
     order by coalesce(r.done_at, r.created_at) desc
     limit 1;
  end if;

  if rid is not null then
    live := public.vg_request_get(p_dev, rid);
    return live || jsonb_build_object('active', live, 'rate', null);
  end if;
  if rate_id is not null then
    rate := public.vg_request_get(p_dev, rate_id);
    return jsonb_build_object('active', null, 'rate', rate);
  end if;
  return null;
end;
$function$;

revoke all on function public.vg_client_active(text) from public;
grant execute on function public.vg_client_active(text) to anon, authenticated;
