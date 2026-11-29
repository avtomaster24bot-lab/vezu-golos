-- ВЕЗУ Голос: водитель может предлагать цену сколько угодно раз (выше/ниже).
-- Каждое предложение — новая строка vg_responses (новый id), прошлое ожидающее
-- помечается 'superseded'. Строки не удаляются.
-- Уникальность (request_id, driver_id) заменена на «не больше одного pending».

alter table public.vg_responses
  add column if not exists updated_at timestamptz not null default now();

create or replace function vg_private.touch_response()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  NEW.updated_at := now();
  return NEW;
end;
$$;
drop trigger if exists vg_responses_touch on public.vg_responses;
create trigger vg_responses_touch before update on public.vg_responses
  for each row execute function vg_private.touch_response();

alter table public.vg_responses drop constraint if exists vg_responses_status_check;
alter table public.vg_responses
  add constraint vg_responses_status_check
  check (status in ('pending', 'accepted', 'declined', 'withdrawn', 'expired', 'superseded'));

create unique index if not exists vg_responses_one_pending
  on public.vg_responses (request_id, driver_id) where status = 'pending';
alter table public.vg_responses drop constraint if exists vg_responses_request_id_driver_id_key;
create index if not exists vg_responses_req_drv on public.vg_responses (request_id, driver_id, created_at desc);

create or replace function public.vg_take(p_key text, p_id uuid, p_price integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  d public.vg_drivers%rowtype;
  r public.vg_requests%rowtype;
  accept_at integer;
  offer public.vg_responses%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  if d.photo_path is null then raise exception 'need_photo'; end if;
  if d.mod_status is distinct from 'approved' then raise exception 'not_approved'; end if;
  if p_price is not null and (p_price < 500 or p_price > 99999999) then raise exception 'bad_price'; end if;

  select * into r from public.vg_requests
   where id = p_id and status = 'open'
     and city = d.city and tonnage_kg <= d.tonnage_kg
     and created_at > now() - interval '24 hours'
   for update;
  if not found then raise exception 'already'; end if;

  if r.price_tenge is null then
    if p_price is null then raise exception 'need_price'; end if;
    accept_at := null;
  elsif p_price is null or p_price = r.price_tenge then
    accept_at := r.price_tenge;
  else
    accept_at := null;
  end if;

  -- прошлое ожидающее предложение этого водителя заменяется новым
  update public.vg_responses
     set status = 'superseded'
   where request_id = r.id and driver_id = d.id and status = 'pending';

  insert into public.vg_responses (request_id, driver_id, price_tenge, status)
  values (r.id, d.id, coalesce(accept_at, p_price), case when accept_at is not null then 'accepted' else 'pending' end)
  returning * into offer;

  if accept_at is not null then
    r := vg_private.match_request(r.id, d.id, accept_at);
    return jsonb_build_object(
      'id', r.id, 'status', 'taken', 'offer_status', 'accepted', 'response_id', offer.id,
      'client_phone', r.phone, 'tonnage_kg', r.tonnage_kg, 'city', r.city,
      'cargo', r.cargo, 'agreed_price', r.agreed_price
    );
  end if;

  return jsonb_build_object(
    'id', r.id, 'status', 'open', 'offer_status', 'pending',
    'price_tenge', offer.price_tenge, 'tonnage_kg', r.tonnage_kg,
    'city', r.city, 'cargo', r.cargo, 'response_id', offer.id,
    'updated_at', offer.updated_at
  );
end;
$$;

create or replace function public.vg_admin_assign(p_session text, p_request uuid, p_driver uuid, p_price integer default null)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
declare d public.vg_drivers%rowtype;
declare price integer;
begin
  perform vg_private.require_admin_session(p_session);
  perform vg_private.settle_delivered();
  select * into r from public.vg_requests where id = p_request for update;
  if not found or r.status <> 'open' then raise exception 'already'; end if;
  select * into d from public.vg_drivers where id = p_driver;
  if not found then raise exception 'no_driver'; end if;
  if d.mod_status is distinct from 'approved' or d.photo_path is null then raise exception 'not_approved'; end if;
  if d.city is distinct from r.city then raise exception 'bad_city'; end if;
  if d.tonnage_kg < r.tonnage_kg then raise exception 'bad_tonnage'; end if;
  price := coalesce(p_price, r.price_tenge);
  if price is null or price < 500 or price > 99999999 then raise exception 'need_price'; end if;
  update public.vg_responses set status = 'superseded'
   where request_id = r.id and driver_id = d.id and status = 'pending';
  insert into public.vg_responses (request_id, driver_id, price_tenge, status)
  values (r.id, d.id, price, 'accepted');
  r := vg_private.match_request(r.id, d.id, price);
  return vg_private.job_json(r, true);
end;
$$;

-- клиенту отдаём updated_at, чтобы каждое предложение озвучивалось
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
      'photo_path', d2.photo_path, 'tonnage_kg', d2.tonnage_kg, 'created_at', x.created_at,
      'updated_at', x.updated_at, 'driver_ref', left(md5(x.driver_id::text), 10)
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

revoke all on function vg_private.touch_response() from public, anon, authenticated;
