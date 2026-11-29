-- ВЕЗУ Голос: необязательный маршрут заявки (откуда / куда / км).
-- Столбцы nullable: заявки без маршрута работают как раньше.
alter table public.vg_requests
  add column if not exists from_lat double precision,
  add column if not exists from_lng double precision,
  add column if not exists from_addr text,
  add column if not exists to_lat double precision,
  add column if not exists to_lng double precision,
  add column if not exists to_addr text,
  add column if not exists route_km numeric(7,1);

alter table public.vg_requests drop constraint if exists vg_requests_route_chk;
alter table public.vg_requests add constraint vg_requests_route_chk check (
  (from_lat is null and from_lng is null and to_lat is null and to_lng is null and route_km is null)
  or (
    from_lat between -90 and 90 and from_lng between -180 and 180
    and to_lat between -90 and 90 and to_lng between -180 and 180
    and (route_km is null or route_km between 0 and 5000)
    and char_length(coalesce(from_addr, '')) <= 200
    and char_length(coalesce(to_addr, '')) <= 200
  )
);

-- JSON маршрута или null
create or replace function vg_private.route_json(r public.vg_requests)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, vg_private
as $$
  select case when r.from_lat is null or r.to_lat is null then null else jsonb_build_object(
    'from', jsonb_build_object('lat', r.from_lat, 'lng', r.from_lng, 'addr', r.from_addr),
    'to', jsonb_build_object('lat', r.to_lat, 'lng', r.to_lng, 'addr', r.to_addr),
    'km', r.route_km
  ) end;
$$;
revoke all on function vg_private.route_json(public.vg_requests) from public;

-- Создание заявки: прежние 6 параметров + необязательный p_route
drop function if exists public.vg_create_request(text, text, integer, text, text, integer);
create or replace function public.vg_create_request(
  p_dev text, p_phone text, p_tonnage integer, p_city text, p_cargo text, p_price integer,
  p_route jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  r public.vg_requests%rowtype;
  ph text;
  city text;
  cargo text;
  flat double precision; flng double precision; tlat double precision; tlng double precision;
  faddr text; taddr text; km numeric;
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

  insert into public.vg_requests (dev_hash, phone, tonnage_kg, city, cargo, price_tenge,
    from_lat, from_lng, from_addr, to_lat, to_lng, to_addr, route_km)
  values (vg_private.sha(p_dev), ph, p_tonnage, city, cargo, p_price,
    flat, flng, faddr, tlat, tlng, taddr, case when flat is null then null else km end)
  returning * into r;
  return jsonb_build_object(
    'id', r.id, 'created_at', r.created_at, 'status', r.status,
    'cargo', r.cargo, 'price_tenge', r.price_tenge,
    'route', vg_private.route_json(r)
  );
end;
$$;
revoke all on function public.vg_create_request(text, text, integer, text, text, integer, jsonb) from public;
grant execute on function public.vg_create_request(text, text, integer, text, text, integer, jsonb) to anon, authenticated;

-- Маршруты заявок: водитель (p_key) видит открытые заявки своей ленты и свою заявку в работе;
-- клиент (p_dev) — только свои. Отдельная функция, чтобы не трогать ленту и геттеры.
create or replace function public.vg_request_routes(p_key text, p_dev text, p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  d public.vg_drivers%rowtype;
  out jsonb;
begin
  if p_ids is null or cardinality(p_ids) = 0 then return '{}'::jsonb; end if;
  if cardinality(p_ids) > 60 then raise exception 'too_many'; end if;
  if p_key is not null then
    select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
    if not found then raise exception 'no_driver'; end if;
    select coalesce(jsonb_object_agg(r.id::text, vg_private.route_json(r)), '{}'::jsonb) into out
      from public.vg_requests r
     where r.id = any(p_ids) and r.from_lat is not null
       and (
         r.taken_by = d.id
         or (r.status = 'open' and r.city = d.city and r.tonnage_kg <= d.tonnage_kg
             and r.created_at > now() - interval '24 hours')
       );
    return out;
  end if;
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  select coalesce(jsonb_object_agg(r.id::text, vg_private.route_json(r)), '{}'::jsonb) into out
    from public.vg_requests r
   where r.id = any(p_ids) and r.from_lat is not null and r.dev_hash = vg_private.sha(p_dev);
  return out;
end;
$$;
revoke all on function public.vg_request_routes(text, text, uuid[]) from public;
grant execute on function public.vg_request_routes(text, text, uuid[]) to anon, authenticated;

notify pgrst, 'reload schema';
