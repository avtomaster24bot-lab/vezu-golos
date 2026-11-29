-- Груз, цена и торг: клиент ставит цену, водитель подтверждает или предлагает свою.
alter table public.vg_requests
  add column if not exists cargo text,
  add column if not exists price_tenge integer,
  add column if not exists agreed_price integer;

alter table public.vg_requests drop constraint if exists vg_requests_price_tenge_check;
alter table public.vg_requests
  add constraint vg_requests_price_tenge_check
  check (price_tenge is null or (price_tenge >= 500 and price_tenge <= 99999999));
alter table public.vg_requests drop constraint if exists vg_requests_agreed_price_check;
alter table public.vg_requests
  add constraint vg_requests_agreed_price_check
  check (agreed_price is null or (agreed_price >= 500 and agreed_price <= 99999999));
alter table public.vg_requests drop constraint if exists vg_requests_cargo_len;
alter table public.vg_requests
  add constraint vg_requests_cargo_len check (cargo is null or char_length(cargo) <= 120);

alter table public.vg_responses
  add column if not exists price_tenge integer,
  add column if not exists status text;

update public.vg_responses set status = coalesce(status, 'pending') where status is null;
update public.vg_responses r
   set price_tenge = coalesce(r.price_tenge, q.price_tenge, 0)
  from public.vg_requests q
 where q.id = r.request_id and r.price_tenge is null;

alter table public.vg_responses alter column status set default 'pending';
alter table public.vg_responses alter column status set not null;
alter table public.vg_responses drop constraint if exists vg_responses_status_check;
alter table public.vg_responses
  add constraint vg_responses_status_check check (status in ('pending', 'accepted', 'declined'));
alter table public.vg_responses alter column price_tenge set not null;

create index if not exists vg_responses_req_st on public.vg_responses (request_id, status, created_at);

drop function if exists public.vg_create_request(text, text, integer, text);
drop function if exists public.vg_take(text, uuid);

create or replace function public.vg_create_request(
  p_dev text, p_phone text, p_tonnage integer, p_city text, p_cargo text, p_price integer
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
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  ph := vg_private.norm_phone(p_phone);
  if ph is null then raise exception 'bad_phone'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  city := left(trim(coalesce(p_city, '')), 40);
  if char_length(city) < 2 then raise exception 'bad_city'; end if;
  cargo := nullif(left(trim(coalesce(p_cargo, '')), 120), '');
  if p_price is not null and (p_price < 500 or p_price > 99999999) then raise exception 'bad_price'; end if;
  insert into public.vg_requests (dev_hash, phone, tonnage_kg, city, cargo, price_tenge)
  values (vg_private.sha(p_dev), ph, p_tonnage, city, cargo, p_price)
  returning * into r;
  return jsonb_build_object(
    'id', r.id, 'created_at', r.created_at, 'status', r.status,
    'cargo', r.cargo, 'price_tenge', r.price_tenge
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
  d public.vg_drivers%rowtype;
  stale boolean;
  offers jsonb;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  select * into r from public.vg_requests where id = p_id and dev_hash = vg_private.sha(p_dev);
  if not found then raise exception 'no_request'; end if;
  stale := r.created_at < now() - interval '24 hours';
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'price_tenge', x.price_tenge, 'plate', d2.plate,
      'photo_path', d2.photo_path, 'tonnage_kg', d2.tonnage_kg, 'created_at', x.created_at
    ) order by x.created_at), '[]'::jsonb)
    into offers
    from public.vg_responses x
    join public.vg_drivers d2 on d2.id = x.driver_id
   where x.request_id = r.id and x.status = 'pending';
  if r.status = 'taken' and r.taken_by is not null then
    select * into d from public.vg_drivers where id = r.taken_by;
    return jsonb_build_object(
      'id', r.id, 'status', 'taken', 'tonnage_kg', r.tonnage_kg, 'city', r.city,
      'cargo', r.cargo, 'price_tenge', r.price_tenge, 'agreed_price', r.agreed_price,
      'created_at', r.created_at, 'stale', stale,
      'driver', jsonb_build_object(
        'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
        'city', d.city, 'photo_path', d.photo_path
      )
    );
  end if;
  return jsonb_build_object(
    'id', r.id, 'status', case when stale then 'expired' else r.status end,
    'tonnage_kg', r.tonnage_kg, 'city', r.city, 'cargo', r.cargo,
    'price_tenge', r.price_tenge, 'created_at', r.created_at, 'stale', stale,
    'offers', offers
  );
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
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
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
  return jsonb_build_object('feed', feed, 'decisions', decisions);
end;
$$;

create or replace function vg_private.match_request(p_request uuid, p_driver uuid, p_price integer)
returns public.vg_requests
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare r public.vg_requests%rowtype;
begin
  update public.vg_requests
     set status = 'taken', taken_by = p_driver, agreed_price = p_price
   where id = p_request
     and status = 'open'
     and created_at > now() - interval '24 hours'
  returning * into r;
  if not found then raise exception 'already'; end if;
  update public.vg_responses
     set status = 'declined'
   where request_id = p_request and driver_id <> p_driver and status = 'pending';
  return r;
end;
$$;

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
  if p_price is not null and (p_price < 500 or p_price > 99999999) then raise exception 'bad_price'; end if;

  select * into r from public.vg_requests
   where id = p_id and status = 'open'
     and city = d.city and tonnage_kg <= d.tonnage_kg
     and created_at > now() - interval '24 hours';
  if not found then raise exception 'already'; end if;

  if r.price_tenge is null then
    if p_price is null then raise exception 'need_price'; end if;
    accept_at := null;
  elsif p_price is null or p_price = r.price_tenge then
    accept_at := r.price_tenge;
  else
    accept_at := null;
  end if;

  insert into public.vg_responses (request_id, driver_id, price_tenge, status)
  values (r.id, d.id, coalesce(accept_at, p_price), case when accept_at is not null then 'accepted' else 'pending' end)
  on conflict (request_id, driver_id) do update
    set price_tenge = excluded.price_tenge,
        status = case
          when vg_responses.status = 'accepted' then vg_responses.status
          else excluded.status
        end
  returning * into offer;
  if offer.status = 'accepted' and accept_at is null then
    raise exception 'already';
  end if;

  if accept_at is not null then
    r := vg_private.match_request(r.id, d.id, accept_at);
    return jsonb_build_object(
      'id', r.id, 'status', 'taken', 'offer_status', 'accepted',
      'client_phone', r.phone, 'tonnage_kg', r.tonnage_kg, 'city', r.city,
      'cargo', r.cargo, 'agreed_price', r.agreed_price
    );
  end if;

  return jsonb_build_object(
    'id', r.id, 'status', 'open', 'offer_status', 'pending',
    'price_tenge', offer.price_tenge, 'tonnage_kg', r.tonnage_kg,
    'city', r.city, 'cargo', r.cargo, 'response_id', offer.id
  );
end;
$$;

create or replace function public.vg_offer_decide(p_dev text, p_request_id uuid, p_response_id uuid, p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  r public.vg_requests%rowtype;
  x public.vg_responses%rowtype;
  d public.vg_drivers%rowtype;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  select * into r from public.vg_requests
   where id = p_request_id and dev_hash = vg_private.sha(p_dev);
  if not found then raise exception 'no_request'; end if;
  select * into x from public.vg_responses
   where id = p_response_id and request_id = r.id;
  if not found then raise exception 'no_offer'; end if;
  if x.status <> 'pending' then raise exception 'already'; end if;

  if not p_accept then
    update public.vg_responses set status = 'declined' where id = x.id;
    return jsonb_build_object('id', r.id, 'status', r.status, 'offer_status', 'declined', 'response_id', x.id);
  end if;

  if r.status <> 'open' or r.created_at < now() - interval '24 hours' then raise exception 'already'; end if;
  update public.vg_responses set status = 'accepted' where id = x.id;
  r := vg_private.match_request(r.id, x.driver_id, x.price_tenge);
  select * into d from public.vg_drivers where id = x.driver_id;
  return jsonb_build_object(
    'id', r.id, 'status', 'taken', 'offer_status', 'accepted',
    'agreed_price', r.agreed_price, 'cargo', r.cargo,
    'tonnage_kg', r.tonnage_kg, 'city', r.city,
    'driver', jsonb_build_object(
      'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
      'city', d.city, 'photo_path', d.photo_path
    )
  );
end;
$$;

revoke all on function public.vg_create_request(text, text, integer, text, text, integer) from public;
revoke all on function public.vg_take(text, uuid, integer) from public;
revoke all on function public.vg_offer_decide(text, uuid, uuid, boolean) from public;
revoke all on function public.vg_request_get(text, uuid) from public;
revoke all on function public.vg_driver_feed(text) from public;

grant execute on function public.vg_create_request(text, text, integer, text, text, integer) to anon, authenticated;
grant execute on function public.vg_take(text, uuid, integer) to anon, authenticated;
grant execute on function public.vg_offer_decide(text, uuid, uuid, boolean) to anon, authenticated;
grant execute on function public.vg_request_get(text, uuid) to anon, authenticated;
grant execute on function public.vg_driver_feed(text) to anon, authenticated;
