-- Активная заявка (taken/delivered/open) важнее недавней expired/done,
-- иначе старое автозакрытие перекрывало текущую работу водителя и новую заявку клиента.

create or replace function public.vg_client_active(p_dev text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare rid uuid;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  perform vg_private.settle_delivered();
  select id into rid from public.vg_requests
   where dev_hash = vg_private.sha(p_dev)
     and (
       status in ('open', 'taken', 'delivered')
       or (status = 'done' and (rating is null) and coalesce(done_at, created_at) > now() - interval '24 hours')
       or (status = 'expired' and coalesce(done_note, '') = 'auto: not delivered 12h'
           and coalesce(expired_at, created_at) > now() - interval '24 hours')
     )
     and not (status = 'open' and created_at <= now() - interval '24 hours')
   order by case status
              when 'taken' then 0
              when 'delivered' then 1
              when 'open' then 2
              when 'expired' then 3
              else 4
            end, created_at desc
   limit 1;
  if rid is null then return null; end if;
  return public.vg_request_get(p_dev, rid);
end;
$$;

create or replace function public.vg_driver_active(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare r public.vg_requests%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  perform vg_private.settle_delivered();
  select * into r from public.vg_requests
   where taken_by = d.id
     and (
       status in ('taken', 'delivered')
       or (status = 'done' and coalesce(done_at, created_at) > now() - interval '24 hours')
       or (status = 'expired' and coalesce(done_note, '') = 'auto: not delivered 12h'
           and coalesce(expired_at, taken_at, created_at) > now() - interval '24 hours')
     )
   order by case status
              when 'taken' then 0
              when 'delivered' then 1
              when 'expired' then 2
              else 3
            end, created_at desc
   limit 1;
  if not found then return null; end if;
  return vg_private.job_json(r, true);
end;
$$;
