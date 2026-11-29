-- Hide the driver's own client requests from their feed (same phone or same device).
-- Open requests older than 24 hours stay hidden (existing rule).

drop function if exists public.vg_driver_feed(text);

create or replace function public.vg_driver_feed(p_key text, p_dev text default null)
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
  dev_hash text;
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
  if p_dev is not null and p_dev ~ '^[A-Za-z0-9_-]{16,80}$' then
    dev_hash := vg_private.sha(p_dev);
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
     and r.created_at > now() - interval '24 hours'
     and (d.phone is null or r.phone is null or r.phone <> d.phone)
     and (dev_hash is null or r.dev_hash is distinct from dev_hash);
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

revoke all on function public.vg_driver_feed(text, text) from public;
grant execute on function public.vg_driver_feed(text, text) to anon, authenticated;
