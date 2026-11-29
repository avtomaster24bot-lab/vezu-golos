-- Pending offers expire: closed/taken-by-other/24h-old requests, or no client answer for 2 hours.
-- Rows are marked expired, never deleted.

alter table public.vg_responses drop constraint if exists vg_responses_status_check;
alter table public.vg_responses
  add constraint vg_responses_status_check
  check (status in ('pending', 'accepted', 'declined', 'withdrawn', 'expired'));

create or replace function vg_private.settle_offers()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare n integer := 0;
declare k integer;
begin
  update public.vg_responses x
     set status = 'expired'
   where x.status = 'pending'
     and exists (
       select 1 from public.vg_requests r
        where r.id = x.request_id
          and (
            r.status in ('cancelled', 'expired', 'done')
            or (r.status in ('taken', 'delivered') and r.taken_by is distinct from x.driver_id)
            or r.created_at <= now() - interval '24 hours'
          )
     );
  get diagnostics k = row_count;
  n := n + k;

  update public.vg_responses x
     set status = 'expired'
   where x.status = 'pending'
     and x.created_at <= now() - interval '2 hours';
  get diagnostics k = row_count;
  n := n + k;
  return n;
end;
$$;

revoke all on function vg_private.settle_offers() from public, anon, authenticated;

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
  perform vg_private.settle_offers();
  work := public.vg_driver_active(p_key);
  if d.mod_status is distinct from 'approved' then
    return jsonb_build_object(
      'feed', '[]'::jsonb, 'decisions', '[]'::jsonb, 'work', work, 'closed', null,
      'mod_status', d.mod_status, 'mod_reason', d.mod_reason
    );
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'tonnage_kg', r.tonnage_kg, 'city', r.city, 'created_at', r.created_at,
      'cargo', r.cargo, 'price_tenge', r.price_tenge,
      'my_offer', case when off.id is null then null else jsonb_build_object(
        'id', off.id, 'price_tenge', off.price_tenge, 'status', off.status,
        'created_at', off.created_at
      ) end
    ) order by r.created_at desc), '[]'::jsonb)
    into feed
    from public.vg_requests r
    left join lateral (
      select o.id, o.price_tenge, o.status, o.created_at
        from public.vg_responses o
       where o.request_id = r.id and o.driver_id = d.id
         and o.status in ('pending', 'declined')
       order by case o.status when 'pending' then 0 else 1 end, o.created_at desc
       limit 1
    ) off on true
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
  return jsonb_build_object(
    'feed', feed, 'decisions', decisions, 'work', work, 'closed', closed,
    'mod_status', d.mod_status
  );
end;
$$;

create or replace function public.vg_request_get(p_dev text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  r public.vg_requests%rowtype;
  stale boolean;
  offers jsonb;
  out jsonb;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  perform vg_private.settle_delivered();
  perform vg_private.settle_offers();
  select * into r from public.vg_requests where id = p_id and dev_hash = vg_private.sha(p_dev);
  if not found then raise exception 'no_request'; end if;
  stale := r.status = 'open' and r.created_at < now() - interval '24 hours';
  if r.status in ('taken', 'delivered', 'done') then
    out := vg_private.job_json(r, false);
    return out || jsonb_build_object('stale', false);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'price_tenge', x.price_tenge, 'plate', d2.plate,
      'photo_path', d2.photo_path, 'tonnage_kg', d2.tonnage_kg, 'created_at', x.created_at
    ) order by x.created_at), '[]'::jsonb)
    into offers
    from public.vg_responses x
    join public.vg_drivers d2 on d2.id = x.driver_id
   where x.request_id = r.id and x.status = 'pending';
  return jsonb_build_object(
    'id', r.id, 'status', case when stale then 'expired' else r.status end,
    'tonnage_kg', r.tonnage_kg, 'city', r.city, 'cargo', r.cargo,
    'price_tenge', r.price_tenge, 'created_at', r.created_at, 'stale', stale,
    'cancel_reason', r.cancel_reason, 'cancelled_by', r.cancelled_by,
    'offers', offers
  );
end;
$$;
