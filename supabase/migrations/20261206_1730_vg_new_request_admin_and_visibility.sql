-- ВЕЗУ — груз: «заявку создал, а нигде ничего» (owner t181u).
-- 1) Админу в Telegram приходит каждая новая заявка (кроме тестового города), с числом подходящих водителей.
--    Раньше админ не получал ничего вообще. Запись остаётся в vg_admin_notices (kind='new_request').
-- 2) vg_create_request возвращает drivers/tg: сколько подходящих одобренных водителей в городе (клиент видит «пока никого нет», а не тишину).
-- 3) vg_private.new_request_plan — «сухой прогон»: кому бы ушло уведомление по городу и тоннажу, ничего не отправляя.

create or replace function vg_private.new_request_plan(p_city text, p_tons int, p_dev_hash text default null, p_phone text default null)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, vg_private
as $$
  with m as (
    select d.id, d.tg_notify, d.tg_chat_id,
           exists (select 1 from public.vg_push_subs s where s.driver_id = d.id and (p_dev_hash is null or s.dev_hash is distinct from p_dev_hash)) as has_push,
           vg_private.driver_busy(d.id) as busy
      from public.vg_drivers d
     where d.city = p_city
       and d.tonnage_kg >= p_tons
       and d.photo_path is not null
       and d.mod_status = 'approved'
       and (d.phone is null or p_phone is null or d.phone <> p_phone)
  )
  select jsonb_build_object(
    'drivers', (select count(*) from m),
    'free', (select count(*) from m where not busy),
    'push', (select count(*) from m where has_push and not busy),
    'tg', (select count(*) from m where tg_notify and tg_chat_id is not null and not busy)
  );
$$;
revoke all on function vg_private.new_request_plan(text, int, text, text) from public, anon, authenticated;

create or replace function vg_private.notify_admin_new_request(p_request uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
declare u text;
declare sec text;
declare simulate boolean;
declare plan jsonb;
begin
  select * into r from public.vg_requests where id = p_request;
  if not found then return; end if;
  simulate := r.city is not distinct from 'Тестополь-ВЕЗУ';
  plan := vg_private.new_request_plan(r.city, r.tonnage_kg, r.dev_hash, r.phone);
  insert into public.vg_admin_notices (kind, request_id, payload, simulated, delivered)
  values ('new_request', r.id,
    jsonb_build_object('city', r.city, 'tonnage_kg', r.tonnage_kg, 'cargo', r.cargo, 'plan', plan),
    simulate, false);
  if simulate then return; end if;
  if to_regproc('net.http_post') is null then return; end if;
  select value into u from public.vz_settings where key = 'tg_fn_url';
  if coalesce(u, '') = '' then
    u := 'https://sfgrwquitlnzlkyzashb.supabase.co/functions/v1/vz-tg';
  end if;
  begin
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1'
      into sec using 'vz_tg_notify_secret';
  exception when others then sec := null;
  end;
  if sec is null or sec = '' then return; end if;
  begin
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 5000)'
      using u,
            jsonb_build_object('type', 'vg_new_request', 'request', p_request,
                               'drivers', coalesce((plan->>'drivers')::int, 0), 'tg', coalesce((plan->>'tg')::int, 0)),
            jsonb_build_object('Content-Type', 'application/json', 'x-vz-notify', sec);
    update public.vg_admin_notices
       set delivered = true
     where request_id = p_request and kind = 'new_request' and not simulated
       and created_at > now() - interval '1 minute';
  exception when others then null;
  end;
end;
$$;
revoke all on function vg_private.notify_admin_new_request(uuid) from public, anon, authenticated;

create or replace function vg_private.on_request_change()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'vg_private'
as $function$
begin
  if TG_OP = 'INSERT' and NEW.status = 'open' then
    insert into public.vg_push_jobs (kind, request_id, payload)
    values ('new_request', NEW.id, jsonb_build_object(
      'city', NEW.city, 'tonnage_kg', NEW.tonnage_kg, 'cargo', NEW.cargo, 'price_tenge', NEW.price_tenge
    ));
    begin
      perform vg_private.notify_admin_new_request(NEW.id);
    exception when others then null; -- уведомление админу не должно ломать создание заявки
    end;
  elsif TG_OP = 'UPDATE' and NEW.status = 'taken' and OLD.status is distinct from 'taken' then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('taken', NEW.id, NEW.taken_by, jsonb_build_object('agreed_price', NEW.agreed_price));
  elsif TG_OP = 'UPDATE' and NEW.status = 'delivered' and OLD.status is distinct from 'delivered' then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('delivered', NEW.id, NEW.taken_by, jsonb_build_object('agreed_price', NEW.agreed_price));
  elsif TG_OP = 'UPDATE' and NEW.status = 'done' and OLD.status is distinct from 'done' then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('done', NEW.id, NEW.taken_by, jsonb_build_object(
      'auto', coalesce(NEW.done_note, '') = 'auto: confirm timeout 60m'
    ));
    perform vg_private.queue_feed_catchup(NEW.taken_by);
  elsif TG_OP = 'UPDATE' and NEW.status = 'expired' and OLD.status is distinct from 'expired' then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('expired', NEW.id, NEW.taken_by, jsonb_build_object(
      'note', coalesce(NEW.done_note, NEW.cancel_reason, 'auto: not delivered 12h')
    ));
    perform vg_private.queue_feed_catchup(coalesce(NEW.taken_by, OLD.taken_by));
    perform vg_private.notify_admin_undelivered(NEW.id);
  elsif TG_OP = 'UPDATE' and NEW.status = 'cancelled' and OLD.status is distinct from 'cancelled' then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('cancelled', NEW.id, NEW.taken_by, jsonb_build_object('reason', NEW.cancel_reason, 'by', NEW.cancelled_by));
    perform vg_private.queue_feed_catchup(coalesce(NEW.taken_by, OLD.taken_by));
  elsif TG_OP = 'UPDATE' and NEW.status = 'open' and OLD.status in ('taken', 'delivered') then
    perform vg_private.queue_feed_catchup(OLD.taken_by);
  end if;
  return NEW;
end;
$function$;

-- vg_create_request: тот же код + в ответе число подходящих водителей (drivers/tg)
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
  return jsonb_build_object(
    'id', r.id, 'created_at', r.created_at, 'status', r.status,
    'cargo', r.cargo, 'price_tenge', r.price_tenge,
    'route', vg_private.route_json(r),
    'drivers', coalesce((plan->>'drivers')::int, 0),
    'tg', coalesce((plan->>'tg')::int, 0)
  );
end;
$function$;
