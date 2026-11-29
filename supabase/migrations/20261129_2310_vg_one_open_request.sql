-- t139u: у одного устройства клиента может быть только одна открытая заявка.
-- Раньше новая заявка создавалась, а прежняя оставалась 'open' без хозяина на экране клиента
-- (приложение следит только за последней), и водители видели её до 24 ч.
-- Теперь при создании новой заявки прежние открытые заявки этого устройства помечаются отменёнными (без удаления).
CREATE OR REPLACE FUNCTION public.vg_create_request(p_dev text, p_phone text, p_tonnage integer, p_city text, p_cargo text, p_price integer, p_route jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'extensions', 'public', 'vg_private'
AS $function$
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

  -- прежние открытые заявки этого устройства закрываем (только 'open'; взятые водителем не трогаем)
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
  return jsonb_build_object(
    'id', r.id, 'created_at', r.created_at, 'status', r.status,
    'cargo', r.cargo, 'price_tenge', r.price_tenge,
    'route', vg_private.route_json(r)
  );
end;
$function$;
