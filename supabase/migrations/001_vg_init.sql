-- ВЕЗУ Голос: свои таблицы vg_*, не трогает vz_* и am_*.
create schema if not exists vg_private;
revoke all on schema vg_private from public;
revoke all on schema vg_private from anon, authenticated;

create or replace function vg_private.sha(p text)
returns text
language sql
immutable
parallel safe
set search_path = pg_catalog, extensions
as $$
  select encode(extensions.digest(convert_to(p, 'UTF8'), 'sha256'), 'hex');
$$;

revoke all on function vg_private.sha(text) from public, anon, authenticated;

create table public.vg_drivers (
  id uuid primary key default gen_random_uuid(),
  key_hash text not null unique,
  phone text not null unique check (phone ~ '^7[0-9]{10}$'),
  plate text,
  tonnage_kg integer not null check (tonnage_kg in (500, 1000, 2000, 3000, 5000)),
  city text not null check (char_length(trim(city)) between 2 and 40),
  photo_path text,
  consent_v text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.vg_requests (
  id uuid primary key default gen_random_uuid(),
  dev_hash text not null,
  phone text not null check (phone ~ '^7[0-9]{10}$'),
  tonnage_kg integer not null check (tonnage_kg in (500, 1000, 2000, 3000, 5000)),
  city text not null check (char_length(trim(city)) between 2 and 40),
  status text not null default 'open' check (status in ('open', 'taken')),
  taken_by uuid references public.vg_drivers(id),
  created_at timestamptz not null default now()
);

create index vg_requests_feed on public.vg_requests (city, status, created_at desc);
create index vg_requests_dev on public.vg_requests (dev_hash, created_at desc);
create index vg_drivers_city_ton on public.vg_drivers (city, tonnage_kg);

create table public.vg_responses (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.vg_requests(id) on delete cascade,
  driver_id uuid not null references public.vg_drivers(id),
  created_at timestamptz not null default now(),
  unique (request_id, driver_id)
);

alter table public.vg_drivers enable row level security;
alter table public.vg_requests enable row level security;
alter table public.vg_responses enable row level security;

revoke all on table public.vg_drivers from public, anon, authenticated;
revoke all on table public.vg_requests from public, anon, authenticated;
revoke all on table public.vg_responses from public, anon, authenticated;

create or replace function vg_private.norm_phone(p text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare s text;
begin
  s := regexp_replace(coalesce(p, ''), '\D', '', 'g');
  if length(s) = 11 and substr(s, 1, 1) = '8' then s := '7' || substr(s, 2); end if;
  if s ~ '^7[0-9]{10}$' then return s; end if;
  return null;
end;
$$;

create or replace function vg_private.norm_plate(p text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select nullif(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9А-Яа-я]', '', 'g')), '');
$$;

create or replace function vg_private.require_key(p_key text)
returns text
language plpgsql
immutable
set search_path = pg_catalog, extensions, vg_private
as $$
begin
  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{32,64}$' then
    raise exception 'bad_key';
  end if;
  return vg_private.sha(p_key);
end;
$$;

create or replace function public.vg_ping()
returns boolean
language sql
stable
set search_path = pg_catalog
as $$
  select true;
$$;

create or replace function public.vg_register_driver(
  p_key text, p_phone text, p_plate text, p_tonnage integer, p_city text, p_consent text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  h text;
  ph text;
  pl text;
  city text;
  d public.vg_drivers%rowtype;
begin
  h := vg_private.require_key(p_key);
  ph := vg_private.norm_phone(p_phone);
  if ph is null then raise exception 'bad_phone'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  city := left(trim(coalesce(p_city, '')), 40);
  if char_length(city) < 2 then raise exception 'bad_city'; end if;
  if p_consent is distinct from 'vg_driver_v1' then raise exception 'need_consent'; end if;
  pl := vg_private.norm_plate(p_plate);

  select * into d from public.vg_drivers where key_hash = h;
  if found then
    if exists (select 1 from public.vg_drivers x where x.phone = ph and x.id <> d.id) then
      raise exception 'phone_taken';
    end if;
    update public.vg_drivers
       set phone = ph, plate = pl, tonnage_kg = p_tonnage, city = city,
           consent_v = p_consent, updated_at = now()
     where id = d.id
     returning * into d;
  else
    if exists (select 1 from public.vg_drivers x where x.phone = ph) then
      raise exception 'phone_taken';
    end if;
    insert into public.vg_drivers (key_hash, phone, plate, tonnage_kg, city, consent_v)
    values (h, ph, pl, p_tonnage, city, p_consent)
    returning * into d;
  end if;
  return jsonb_build_object(
    'id', d.id, 'phone', d.phone, 'plate', d.plate,
    'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path
  );
end;
$$;

create or replace function public.vg_me(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then return null; end if;
  return jsonb_build_object(
    'id', d.id, 'phone', d.phone, 'plate', d.plate,
    'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path
  );
end;
$$;

create or replace function public.vg_create_request(
  p_dev text, p_phone text, p_tonnage integer, p_city text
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
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  ph := vg_private.norm_phone(p_phone);
  if ph is null then raise exception 'bad_phone'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  city := left(trim(coalesce(p_city, '')), 40);
  if char_length(city) < 2 then raise exception 'bad_city'; end if;
  insert into public.vg_requests (dev_hash, phone, tonnage_kg, city)
  values (vg_private.sha(p_dev), ph, p_tonnage, city)
  returning * into r;
  return jsonb_build_object('id', r.id, 'created_at', r.created_at, 'status', r.status);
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
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  select * into r from public.vg_requests where id = p_id and dev_hash = vg_private.sha(p_dev);
  if not found then raise exception 'no_request'; end if;
  stale := r.created_at < now() - interval '24 hours';
  if r.status = 'taken' and r.taken_by is not null then
    select * into d from public.vg_drivers where id = r.taken_by;
    return jsonb_build_object(
      'id', r.id, 'status', 'taken', 'tonnage_kg', r.tonnage_kg, 'city', r.city,
      'created_at', r.created_at, 'stale', stale,
      'driver', jsonb_build_object(
        'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
        'city', d.city, 'photo_path', d.photo_path
      )
    );
  end if;
  return jsonb_build_object(
    'id', r.id, 'status', case when stale then 'expired' else r.status end,
    'tonnage_kg', r.tonnage_kg, 'city', r.city, 'created_at', r.created_at, 'stale', stale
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
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'tonnage_kg', r.tonnage_kg, 'city', r.city, 'created_at', r.created_at
    ) order by r.created_at desc)
    from public.vg_requests r
    where r.status = 'open'
      and r.city = d.city
      and r.tonnage_kg <= d.tonnage_kg
      and r.created_at > now() - interval '24 hours'
  ), '[]'::jsonb);
end;
$$;

create or replace function public.vg_take(p_key text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  d public.vg_drivers%rowtype;
  r public.vg_requests%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  if d.photo_path is null then raise exception 'need_photo'; end if;

  update public.vg_requests
     set status = 'taken', taken_by = d.id
   where id = p_id
     and status = 'open'
     and city = d.city
     and tonnage_kg <= d.tonnage_kg
     and created_at > now() - interval '24 hours'
  returning * into r;
  if not found then raise exception 'already'; end if;

  insert into public.vg_responses (request_id, driver_id) values (r.id, d.id)
  on conflict (request_id, driver_id) do nothing;

  return jsonb_build_object(
    'id', r.id, 'status', 'taken',
    'client_phone', r.phone, 'tonnage_kg', r.tonnage_kg, 'city', r.city
  );
end;
$$;

create or replace function public.vg_list_drivers(p_city text, p_tonnage integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare v_city text;
begin
  v_city := left(trim(coalesce(p_city, '')), 40);
  if char_length(v_city) < 2 then raise exception 'bad_city'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
      'city', d.city, 'photo_path', d.photo_path
    ) order by d.tonnage_kg, d.created_at)
    from public.vg_drivers d
    where d.city = v_city
      and d.tonnage_kg >= p_tonnage
      and d.photo_path is not null
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.vg_ping() from public;
revoke all on function public.vg_register_driver(text, text, text, integer, text, text) from public;
revoke all on function public.vg_me(text) from public;
revoke all on function public.vg_create_request(text, text, integer, text) from public;
revoke all on function public.vg_request_get(text, uuid) from public;
revoke all on function public.vg_driver_feed(text) from public;
revoke all on function public.vg_take(text, uuid) from public;
revoke all on function public.vg_list_drivers(text, integer) from public;

grant execute on function public.vg_ping() to anon, authenticated;
grant execute on function public.vg_register_driver(text, text, text, integer, text, text) to anon, authenticated;
grant execute on function public.vg_me(text) to anon, authenticated;
grant execute on function public.vg_create_request(text, text, integer, text) to anon, authenticated;
grant execute on function public.vg_request_get(text, uuid) to anon, authenticated;
grant execute on function public.vg_driver_feed(text) to anon, authenticated;
grant execute on function public.vg_take(text, uuid) to anon, authenticated;
grant execute on function public.vg_list_drivers(text, integer) to anon, authenticated;

-- хранилище фото (публичное чтение, запись только через edge-функцию / service_role)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('vg_photos', 'vg_photos', true, 524288, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "vg_photos_public_read" on storage.objects;
create policy "vg_photos_public_read"
  on storage.objects for select
  to anon, authenticated, public
  using (bucket_id = 'vg_photos');
