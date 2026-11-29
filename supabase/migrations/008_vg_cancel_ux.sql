-- Отмена после сделки: повторная рассылка, отзыв предложения, причина в ленте водителя.

create or replace function public.vg_rebroadcast(p_dev text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'forbidden'; end if;
  perform vg_private.settle_delivered();
  select * into r from public.vg_requests
   where id = p_id and dev_hash = vg_private.sha(p_dev);
  if not found then raise exception 'forbidden'; end if;
  if r.status <> 'open' then raise exception 'not_open'; end if;
  if r.cancelled_by is distinct from 'driver' then raise exception 'not_reopen'; end if;

  update public.vg_requests
     set created_at = now(), cancelled_by = null, cancel_reason = null
   where id = r.id and status = 'open' and cancelled_by = 'driver'
   returning * into r;

  insert into public.vg_push_jobs (kind, request_id, payload)
  values ('new_request', r.id, jsonb_build_object(
    'city', r.city, 'tonnage_kg', r.tonnage_kg, 'cargo', r.cargo, 'price_tenge', r.price_tenge, 'rebroadcast', true
  ));

  return jsonb_build_object(
    'id', r.id, 'status', r.status, 'created_at', r.created_at,
    'tonnage_kg', r.tonnage_kg, 'city', r.city, 'cargo', r.cargo,
    'price_tenge', r.price_tenge, 'cancelled_by', r.cancelled_by, 'cancel_reason', r.cancel_reason
  );
end;
$$;

alter table public.vg_responses drop constraint if exists vg_responses_status_check;
alter table public.vg_responses add constraint vg_responses_status_check
  check (status in ('pending', 'accepted', 'declined', 'withdrawn'));

create or replace function public.vg_withdraw_offer(p_key text, p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare x public.vg_responses%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  update public.vg_responses
     set status = 'withdrawn'
   where request_id = p_request_id and driver_id = d.id and status = 'pending'
   returning * into x;
  if not found then raise exception 'no_offer'; end if;
  return jsonb_build_object('id', x.request_id, 'response_id', x.id, 'status', 'withdrawn');
end;
$$;

create or replace function public.vg_driver_feed(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  d public.vg_drivers%rowtype;
  feed jsonb;
  decisions jsonb;
  work jsonb;
  closed jsonb;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  perform vg_private.settle_delivered();
  work := public.vg_driver_active(p_key);
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'tonnage_kg', r.tonnage_kg, 'city', r.city, 'created_at', r.created_at,
      'cargo', r.cargo, 'price_tenge', r.price_tenge,
      'my_offer', case when off.id is null then null else jsonb_build_object(
        'id', off.id, 'price_tenge', off.price_tenge, 'status', off.status
      ) end
    ) order by r.created_at desc), '[]'::jsonb)
    into feed
    from public.vg_requests r
    left join public.vg_responses off on off.request_id = r.id and off.driver_id = d.id
   where r.status = 'open'
     and r.city = d.city
     and r.tonnage_kg <= d.tonnage_kg
     and r.created_at > now() - interval '24 hours';
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'request_id', x.request_id, 'status', x.status,
      'price_tenge', x.price_tenge, 'cargo', r.cargo, 'tonnage_kg', r.tonnage_kg,
      'city', r.city, 'client_phone', case when x.status = 'accepted' then r.phone else null end
    ) order by x.created_at desc), '[]'::jsonb)
    into decisions
    from public.vg_responses x
    join public.vg_requests r on r.id = x.request_id
   where x.driver_id = d.id
     and x.status in ('accepted', 'declined')
     and x.created_at > now() - interval '24 hours';
  select jsonb_build_object('id', j.request_id, 'reason', j.payload->>'reason', 'by', j.payload->>'by')
    into closed
    from public.vg_push_jobs j
   where j.kind = 'cancelled'
     and coalesce(j.payload->>'by', '') = 'client'
     and j.created_at > now() - interval '2 hours'
     and (
       j.driver_id = d.id
       or j.request_id in (select id from public.vg_requests where taken_by = d.id)
     )
   order by j.created_at desc
   limit 1;
  return jsonb_build_object('feed', feed, 'decisions', decisions, 'work', work, 'closed', closed);
end;
$$;

revoke all on function public.vg_rebroadcast(text, uuid) from public;
revoke all on function public.vg_withdraw_offer(text, uuid) from public;
grant execute on function public.vg_rebroadcast(text, uuid) to anon, authenticated;
grant execute on function public.vg_withdraw_offer(text, uuid) to anon, authenticated;
grant execute on function public.vg_driver_feed(text) to anon, authenticated;
