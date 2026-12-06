-- ВЕЗУ — груз (owner t194u): клиенту видно, какие тоннажи есть в его городе.
-- RPC возвращает только список грузоподъёмностей и число машин, без телефонов, имён и госномеров.
-- Считаем одобренных, с фото, не заблокированных, с действующей оплатой.
-- vg_create_request дополнительно отдаёт это в поле capacity, чтобы после отправки
-- отличить «водителей нет вообще» от «есть, но меньшей грузоподъёмности».

create or replace function public.vg_city_capacity(p_city text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  city_v text;
  items jsonb;
  n int;
  max_kg int;
begin
  city_v := left(trim(coalesce(p_city, '')), 40);
  if char_length(city_v) < 2 then raise exception 'bad_city'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('kg', t.kg, 'n', t.n) order by t.kg), '[]'::jsonb),
         coalesce(sum(t.n), 0)::int,
         max(t.kg)
    into items, n, max_kg
    from (
      select d.tonnage_kg as kg, count(*)::int as n
        from public.vg_drivers d
       where d.city = city_v
         and d.mod_status = 'approved'
         and d.photo_path is not null
         and not coalesce(d.blocked, false)
         and d.paid_until is not null
         and d.paid_until > now()
       group by d.tonnage_kg
    ) t;
  return jsonb_build_object(
    'city', city_v,
    'items', items,
    'drivers', n,
    'max_kg', max_kg
  );
end;
$$;

revoke all on function public.vg_city_capacity(text) from public;
grant execute on function public.vg_city_capacity(text) to anon, authenticated;

create or replace function public.vg_create_request(p_dev text, p_phone text, p_tonnage integer, p_city text, p_cargo text, p_price integer, p_route jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'extensions', 'public', 'vg_private'
as $function$
declare
  r public.vg_requests%rowtype;
  ph text;
  city text;
  cargo text;
  flat double precision; flng double precision; tlat double precision; tlng double precision;
  faddr text; taddr text; km numeric;
  plan jsonb;
  cap jsonb;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  ph := vg_private.norm_phone(p_phone);
  if ph is null then raise exception 'bad_phone'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  city := left(trim(coalesce(p_city, '')), 40);
  if char_length(city) < 2 then raise exception 'bad_city'; end if;
  cargo := nullif(left(trim(coalesce(p_cargo, '')), 120), '');
  if p_price is not null and (p_price < 500 or p_price > 99999999) then raise exception 'bad_price'; end if;

  if p_route is not null and jsonb_typeof(p_route) = 'object'
     and p_route ? 'from' and p_route ? 'to' then
    begin
      flat := (p_route #>> '{from,lat}')::double precision;
      flng := (p_route #>> '{from,lng}')::double precision;
      tlat := (p_route #>> '{to,lat}')::double precision;
      tlng := (p_route #>> '{to,lng}')::double precision;
      km := round(nullif(p_route ->> 'km', '')::numeric, 1);
    exception when others then raise exception 'bad_route';
    end;
    if flat is null or flng is null or tlat is null or tlng is null
       or flat not between -90 and 90 or tlat not between -90 and 90
       or flng not between -180 and 180 or tlng not between -180 and 180 then
      raise exception 'bad_route';
    end if;
    if km is not null and (km < 0 or km > 5000) then raise exception 'bad_route'; end if;
    faddr := nullif(left(trim(coalesce(p_route #>> '{from,addr}', '')), 200), '');
    taddr := nullif(left(trim(coalesce(p_route #>> '{to,addr}', '')), 200), '');
  end if;

  update public.vg_requests
     set status = 'cancelled', cancelled_by = 'client',
         cancel_reason = coalesce(cancel_reason, 'auto: заменена новой заявкой')
   where dev_hash = vg_private.sha(p_dev) and status = 'open';
  update public.vg_responses x
     set status = 'expired'
   where x.status = 'pending'
     and exists (select 1 from public.vg_requests q where q.id = x.request_id and q.status = 'cancelled'
                  and q.dev_hash = vg_private.sha(p_dev));

  insert into public.vg_requests (dev_hash, phone, tonnage_kg, city, cargo, price_tenge,
    from_lat, from_lng, from_addr, to_lat, to_lng, to_addr, route_km)
  values (vg_private.sha(p_dev), ph, p_tonnage, city, cargo, p_price,
    flat, flng, faddr, tlat, tlng, taddr, case when flat is null then null else km end)
  returning * into r;
  plan := vg_private.new_request_plan(r.city, r.tonnage_kg, r.dev_hash, r.phone);
  cap := public.vg_city_capacity(r.city);
  return jsonb_build_object(
    'id', r.id, 'created_at', r.created_at, 'status', r.status,
    'cargo', r.cargo, 'price_tenge', r.price_tenge,
    'route', vg_private.route_json(r),
    'drivers', coalesce((plan->>'drivers')::int, 0),
    'tg', coalesce((plan->>'tg')::int, 0),
    'capacity', cap
  );
end;
$function$;
