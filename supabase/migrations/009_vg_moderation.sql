-- Модерация карточек водителей и админка ВЕЗУ Голос.
-- Живые одобренные данные остаются в vg_drivers; правки — в vg_driver_pending.
-- Существующие карточки с фото (в т.ч. Талдыкорган) получают status approved.

alter table public.vg_drivers
  add column if not exists mod_status text,
  add column if not exists mod_reason text,
  add column if not exists mod_at timestamptz;

update public.vg_drivers
   set mod_status = 'approved', mod_at = now()
 where photo_path is not null
   and coalesce(mod_status, '') = '';

update public.vg_drivers
   set mod_status = 'pending'
 where mod_status is null;

alter table public.vg_drivers
  alter column mod_status set default 'pending',
  alter column mod_status set not null;

alter table public.vg_drivers drop constraint if exists vg_drivers_mod_status_check;
alter table public.vg_drivers
  add constraint vg_drivers_mod_status_check
  check (mod_status in ('pending', 'approved', 'rejected'));
alter table public.vg_drivers drop constraint if exists vg_drivers_mod_reason_len;
alter table public.vg_drivers
  add constraint vg_drivers_mod_reason_len
  check (mod_reason is null or char_length(mod_reason) <= 400);

create index if not exists vg_drivers_mod_status_idx on public.vg_drivers (mod_status);

create table if not exists public.vg_driver_pending (
  driver_id uuid primary key references public.vg_drivers(id) on delete cascade,
  phone text,
  plate text,
  tonnage_kg integer,
  city text,
  photo_path text,
  submitted_at timestamptz not null default now()
);
revoke all on table public.vg_driver_pending from public, anon, authenticated;

create table if not exists public.vg_admin_logins (
  nonce_hash text primary key,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  redeemed_at timestamptz
);
revoke all on table public.vg_admin_logins from public, anon, authenticated;

create table if not exists public.vg_admin_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz
);
revoke all on table public.vg_admin_sessions from public, anon, authenticated;

create table if not exists public.vg_admin_fix_wait (
  chat_id bigint primary key,
  driver_id uuid not null references public.vg_drivers(id) on delete cascade,
  expires_at timestamptz not null
);
revoke all on table public.vg_admin_fix_wait from public, anon, authenticated;

do $$
declare c name;
begin
  select conname into c from pg_constraint
   where conrelid = 'public.vg_push_jobs'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~ 'kind';
  if c is not null then execute format('alter table public.vg_push_jobs drop constraint %I', c); end if;
end $$;
alter table public.vg_push_jobs
  add constraint vg_push_jobs_kind_check
  check (kind in ('new_request','new_offer','taken','agreed','declined','cancelled','delivered','done','reopened','mod_approved','mod_rejected'));

-- ---- helpers ----

create or replace function vg_private.driver_card_json(d public.vg_drivers)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare rate jsonb;
declare p public.vg_driver_pending%rowtype;
begin
  rate := vg_private.driver_rating(d.id);
  select * into p from public.vg_driver_pending where driver_id = d.id;
  return jsonb_build_object(
    'id', d.id, 'phone', d.phone, 'plate', d.plate,
    'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path,
    'mod_status', d.mod_status, 'mod_reason', d.mod_reason, 'mod_at', d.mod_at,
    'rating_avg', rate->>'avg', 'rating_n', coalesce((rate->>'n')::int, 0),
    'pending_review', p.driver_id is not null,
    'pending', case when p.driver_id is null then null else jsonb_build_object(
      'phone', p.phone, 'plate', p.plate, 'tonnage_kg', p.tonnage_kg,
      'city', p.city, 'photo_path', p.photo_path, 'submitted_at', p.submitted_at
    ) end
  );
end;
$$;

create or replace function vg_private.require_admin_session(p_session text)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare s public.vg_admin_sessions%rowtype;
begin
  if p_session is null or length(p_session) < 24 then raise exception 'no_session'; end if;
  select * into s from public.vg_admin_sessions
   where token_hash = vg_private.sha(p_session)
     and expires_at > now();
  if not found then raise exception 'no_session'; end if;
  update public.vg_admin_sessions set last_used_at = now() where id = s.id;
  return s.id;
end;
$$;

create or replace function vg_private.pending_phone_taken(p_driver uuid, p_phone text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists(
    select 1 from public.vg_drivers x
     where x.phone = p_phone and (p_driver is null or x.id <> p_driver)
  ) or exists(
    select 1 from public.vg_driver_pending p
     where p.phone = p_phone and (p_driver is null or p.driver_id <> p_driver)
  );
$$;

create or replace function vg_private.notify_admin_profile(p_driver uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare p public.vg_driver_pending%rowtype;
declare city text;
declare u text;
declare sec text;
begin
  select * into d from public.vg_drivers where id = p_driver;
  if not found then return; end if;
  select * into p from public.vg_driver_pending where driver_id = p_driver;
  city := coalesce(p.city, d.city);
  if city is not distinct from 'Тестополь-ВЕЗУ' then return; end if;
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
            jsonb_build_object('type', 'vg_admin_profile', 'driver', p_driver),
            jsonb_build_object('Content-Type', 'application/json', 'x-vz-notify', sec);
  exception when others then null;
  end;
end;
$$;

create or replace function vg_private.apply_driver_pending(p_driver uuid)
returns public.vg_drivers
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare p public.vg_driver_pending%rowtype;
begin
  select * into p from public.vg_driver_pending where driver_id = p_driver;
  if found then
    if p.phone is not null and vg_private.pending_phone_taken(p_driver, p.phone) then
      raise exception 'phone_taken';
    end if;
    update public.vg_drivers
       set phone = coalesce(p.phone, phone),
           plate = coalesce(p.plate, plate),
           tonnage_kg = coalesce(p.tonnage_kg, tonnage_kg),
           city = coalesce(p.city, city),
           photo_path = coalesce(p.photo_path, photo_path),
           mod_status = 'approved',
           mod_reason = null,
           mod_at = now(),
           updated_at = now()
     where id = p_driver
     returning * into d;
    delete from public.vg_driver_pending where driver_id = p_driver;
  else
    update public.vg_drivers
       set mod_status = 'approved', mod_reason = null, mod_at = now(), updated_at = now()
     where id = p_driver
     returning * into d;
  end if;
  insert into public.vg_push_jobs (kind, driver_id, payload)
  values ('mod_approved', p_driver, jsonb_build_object('status', 'approved'));
  return d;
end;
$$;

create or replace function vg_private.reject_driver(p_driver uuid, p_reason text, p_fix boolean)
returns public.vg_drivers
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare reason text;
begin
  reason := left(trim(coalesce(p_reason, '')), 400);
  if char_length(reason) < 2 then
    reason := case when p_fix
      then 'Нужно исправить данные или фото машины и отправить ещё раз.'
      else 'Заявка отклонена. Проверьте данные и фото, затем отправьте ещё раз.' end;
  end if;
  update public.vg_drivers
     set mod_status = case
           when mod_status = 'approved' then 'approved'
           else 'rejected' end,
         mod_reason = reason,
         mod_at = now(),
         updated_at = now()
   where id = p_driver
   returning * into d;
  -- правка одобренной карточки: живые данные остаются, pending ждёт новой подачи
  if d.mod_status = 'approved' and exists (select 1 from public.vg_driver_pending where driver_id = p_driver) then
    delete from public.vg_driver_pending where driver_id = p_driver;
  elsif d.mod_status = 'rejected' then
    delete from public.vg_driver_pending where driver_id = p_driver;
  end if;
  insert into public.vg_push_jobs (kind, driver_id, payload)
  values ('mod_rejected', p_driver, jsonb_build_object('reason', reason, 'fix', p_fix));
  return d;
end;
$$;

create or replace function public.vg_internal_mod_decide(p_driver uuid, p_decide text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  if p_decide = 'ok' then
    d := vg_private.apply_driver_pending(p_driver);
  elsif p_decide in ('no', 'fix') then
    d := vg_private.reject_driver(p_driver, p_reason, p_decide = 'fix');
  else
    raise exception 'bad_decide';
  end if;
  if d.id is null then raise exception 'no_driver'; end if;
  return vg_private.driver_card_json(d);
end;
$$;

-- ---- driver RPCs ----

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
  return vg_private.driver_card_json(d);
end;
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
  city_v text;
  d public.vg_drivers%rowtype;
  is_new boolean := false;
begin
  h := vg_private.require_key(p_key);
  ph := vg_private.norm_phone(p_phone);
  if ph is null or ph !~ '^77[0-9]{9}$' then raise exception 'bad_phone'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  city_v := left(trim(coalesce(p_city, '')), 40);
  if char_length(city_v) < 2 then raise exception 'bad_city'; end if;
  if p_consent is distinct from 'vg_driver_v1' then raise exception 'need_consent'; end if;
  pl := vg_private.norm_plate(p_plate);

  select * into d from public.vg_drivers where key_hash = h;
  if found then
    if d.mod_status = 'approved' then
      -- повторная регистрация тем же ключом не должна затирать живую карточку
      return public.vg_update_driver(p_key, p_phone, p_plate, p_tonnage, p_city);
    end if;
    if vg_private.pending_phone_taken(d.id, ph) then raise exception 'phone_taken'; end if;
    update public.vg_drivers
       set phone = ph, plate = pl, tonnage_kg = p_tonnage, city = city_v,
           consent_v = p_consent, mod_status = 'pending', mod_reason = null,
           updated_at = now()
     where id = d.id
     returning * into d;
  else
    if vg_private.pending_phone_taken(null, ph) then raise exception 'phone_taken'; end if;
    insert into public.vg_drivers (key_hash, phone, plate, tonnage_kg, city, consent_v, mod_status)
    values (h, ph, pl, p_tonnage, city_v, p_consent, 'pending')
    returning * into d;
    is_new := true;
  end if;
  if d.photo_path is not null then
    perform vg_private.notify_admin_profile(d.id);
  end if;
  return vg_private.driver_card_json(d);
end;
$$;

create or replace function public.vg_update_driver(
  p_key text, p_phone text, p_plate text, p_tonnage integer, p_city text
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
  city_v text;
  d public.vg_drivers%rowtype;
begin
  h := vg_private.require_key(p_key);
  ph := vg_private.norm_phone(p_phone);
  if ph is null or ph !~ '^77[0-9]{9}$' then raise exception 'bad_phone'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  city_v := left(trim(coalesce(p_city, '')), 40);
  if char_length(city_v) < 2 then raise exception 'bad_city'; end if;
  pl := vg_private.norm_plate(p_plate);

  select * into d from public.vg_drivers where key_hash = h;
  if not found then raise exception 'no_driver'; end if;
  if vg_private.pending_phone_taken(d.id, ph) then raise exception 'phone_taken'; end if;

  if d.mod_status = 'approved' then
    insert into public.vg_driver_pending (driver_id, phone, plate, tonnage_kg, city, photo_path, submitted_at)
    values (d.id, ph, pl, p_tonnage, city_v,
            (select photo_path from public.vg_driver_pending where driver_id = d.id),
            now())
    on conflict (driver_id) do update
      set phone = excluded.phone, plate = excluded.plate,
          tonnage_kg = excluded.tonnage_kg, city = excluded.city,
          submitted_at = now();
    perform vg_private.notify_admin_profile(d.id);
    return vg_private.driver_card_json(d);
  end if;

  update public.vg_drivers
     set phone = ph, plate = pl, tonnage_kg = p_tonnage, city = city_v,
         mod_status = 'pending', mod_reason = null, updated_at = now()
   where id = d.id
   returning * into d;
  if d.photo_path is not null then
    perform vg_private.notify_admin_profile(d.id);
  end if;
  return vg_private.driver_card_json(d);
end;
$$;

-- фото для уже одобренной карточки: путь пишет vg-photo в pending; этот RPC только отмечает и уведомляет
create or replace function public.vg_set_pending_photo(p_key text, p_path text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare path text;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  path := left(trim(coalesce(p_path, '')), 200);
  if path is null or path !~ ('^' || d.id::text || '/[A-Za-z0-9._-]+$') then raise exception 'bad_photo'; end if;
  if d.mod_status = 'approved' then
    insert into public.vg_driver_pending (driver_id, phone, plate, tonnage_kg, city, photo_path, submitted_at)
    values (d.id, d.phone, d.plate, d.tonnage_kg, d.city, path, now())
    on conflict (driver_id) do update
      set photo_path = excluded.photo_path, submitted_at = now();
    perform vg_private.notify_admin_profile(d.id);
    return vg_private.driver_card_json(d);
  end if;
  update public.vg_drivers
     set photo_path = path, mod_status = 'pending', mod_reason = null, updated_at = now()
   where id = d.id
   returning * into d;
  perform vg_private.notify_admin_profile(d.id);
  return vg_private.driver_card_json(d);
end;
$$;

create or replace function vg_private.match_request(p_request uuid, p_driver uuid, p_price integer)
returns public.vg_requests
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare r public.vg_requests%rowtype;
declare d public.vg_drivers%rowtype;
begin
  perform vg_private.settle_delivered();
  select * into d from public.vg_drivers where id = p_driver;
  if not found or d.mod_status is distinct from 'approved' or d.photo_path is null then
    raise exception 'not_approved';
  end if;
  if vg_private.driver_busy(p_driver, p_request) then raise exception 'busy'; end if;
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
  if d.mod_status is distinct from 'approved' then raise exception 'not_approved'; end if;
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

create or replace function public.vg_list_drivers(p_city text, p_tonnage integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare v_city text;
begin
  v_city := left(trim(coalesce(p_city, '')), 40);
  if char_length(v_city) < 2 then raise exception 'bad_city'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
      'city', d.city, 'photo_path', d.photo_path,
      'rating_avg', (vg_private.driver_rating(d.id)->>'avg'),
      'rating_n', coalesce((vg_private.driver_rating(d.id)->>'n')::int, 0)
    ) order by d.tonnage_kg, d.created_at)
    from public.vg_drivers d
    where d.city = v_city
      and d.tonnage_kg >= p_tonnage
      and d.photo_path is not null
      and d.mod_status = 'approved'
  ), '[]'::jsonb);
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
  return jsonb_build_object(
    'feed', feed, 'decisions', decisions, 'work', work, 'closed', closed,
    'mod_status', d.mod_status
  );
end;
$$;

create or replace function public.vg_internal_subs_for_job(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare j public.vg_push_jobs%rowtype;
declare r public.vg_requests%rowtype;
declare subs jsonb;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  select * into j from public.vg_push_jobs where id = p_job_id;
  if not found then return '[]'::jsonb; end if;
  if j.request_id is not null then
    select * into r from public.vg_requests where id = j.request_id;
  end if;
  if j.kind in ('new_offer', 'taken', 'delivered', 'reopened') then
    select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
      into subs from public.vg_push_subs s where r.id is not null and s.dev_hash = r.dev_hash;
  elsif j.kind in ('agreed', 'declined', 'cancelled', 'done', 'mod_approved', 'mod_rejected') then
    if j.kind in ('mod_approved', 'mod_rejected') then
      select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
        into subs from public.vg_push_subs s where s.driver_id = j.driver_id;
    elsif j.kind = 'cancelled' and (j.payload->>'by') = 'client' then
      select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
        into subs from public.vg_push_subs s
       where s.driver_id = coalesce(j.driver_id, r.taken_by)
          or s.driver_id in (select driver_id from public.vg_responses where request_id = j.request_id);
    elsif j.kind = 'cancelled' then
      select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
        into subs from public.vg_push_subs s
        where s.driver_id in (select driver_id from public.vg_responses where request_id = j.request_id)
           or s.dev_hash = r.dev_hash;
    else
      select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
        into subs from public.vg_push_subs s where s.driver_id = j.driver_id;
    end if;
  elsif j.kind = 'new_request' then
    select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
      into subs
      from public.vg_push_subs s
      join public.vg_drivers d on d.id = s.driver_id
     where r.id is not null
       and d.city = r.city
       and d.tonnage_kg >= r.tonnage_kg
       and d.photo_path is not null
       and d.mod_status = 'approved';
  else
    subs := '[]'::jsonb;
  end if;
  return coalesce(subs, '[]'::jsonb);
end;
$$;

-- ---- admin login ----

create or replace function public.vg_admin_tg_status()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'linked', public.vz_tg_admin_chat() is not null,
    'bot', 'vezu_orders_bot'
  );
$$;

create or replace function public.vg_admin_tg_link(p_session text default null)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare tok text;
declare linked boolean;
begin
  linked := public.vz_tg_admin_chat() is not null;
  if linked then
    perform vg_private.require_admin_session(p_session);
  end if;
  delete from public.vz_tg_admin_links where expires_at < now();
  tok := encode(extensions.gen_random_bytes(16), 'hex');
  insert into public.vz_tg_admin_links(token, expires_at) values (tok, now() + interval '30 minutes');
  return jsonb_build_object(
    'token', tok,
    'bot', 'vezu_orders_bot',
    'start', 'admin_' || tok,
    'url', 'https://t.me/vezu_orders_bot?start=admin_' || tok,
    'linked', linked
  );
end;
$$;

create or replace function public.vg_admin_login_start()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare tok text;
begin
  delete from public.vg_admin_logins where expires_at < now() - interval '1 day';
  tok := encode(extensions.gen_random_bytes(16), 'hex');
  insert into public.vg_admin_logins(nonce_hash, expires_at)
  values (vg_private.sha(tok), now() + interval '15 minutes');
  return jsonb_build_object(
    'nonce', tok,
    'bot', 'vezu_orders_bot',
    'url', 'https://t.me/vezu_orders_bot?start=vglogin_' || tok
  );
end;
$$;

create or replace function public.vg_admin_login_confirm(p_nonce text, p_chat bigint)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare admin bigint;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  admin := public.vz_tg_admin_chat();
  if admin is null or p_chat is null or admin <> p_chat then
    return false;
  end if;
  if p_nonce is null or p_nonce !~ '^[a-f0-9]{32}$' then return false; end if;
  update public.vg_admin_logins
     set confirmed_at = now()
   where nonce_hash = vg_private.sha(lower(p_nonce))
     and expires_at > now()
     and redeemed_at is null;
  return found;
end;
$$;

create or replace function public.vg_admin_login_from_command(p_chat bigint)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare tok text;
declare admin bigint;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  admin := public.vz_tg_admin_chat();
  if admin is null or p_chat is null or admin <> p_chat then
    raise exception 'forbidden';
  end if;
  tok := encode(extensions.gen_random_bytes(16), 'hex');
  insert into public.vg_admin_logins(nonce_hash, expires_at, confirmed_at)
  values (vg_private.sha(tok), now() + interval '15 minutes', now());
  return jsonb_build_object(
    'nonce', tok,
    'url', 'https://avtomaster24bot-lab.github.io/vezu-golos/admin.html?login=' || tok
  );
end;
$$;

create or replace function public.vg_admin_login_poll(p_nonce text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare l public.vg_admin_logins%rowtype;
declare raw text;
begin
  if p_nonce is null or p_nonce !~ '^[a-f0-9]{32}$' then
    return jsonb_build_object('ok', false, 'status', 'bad');
  end if;
  select * into l from public.vg_admin_logins where nonce_hash = vg_private.sha(lower(p_nonce));
  if not found or l.expires_at <= now() then
    return jsonb_build_object('ok', false, 'status', 'expired');
  end if;
  if l.redeemed_at is not null then
    return jsonb_build_object('ok', false, 'status', 'used');
  end if;
  if l.confirmed_at is null then
    return jsonb_build_object('ok', false, 'status', 'wait');
  end if;
  raw := replace(replace(replace(rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='), '+', '-'), '/', '_'), E'\n', '');
  insert into public.vg_admin_sessions(token_hash, expires_at)
  values (vg_private.sha(raw), now() + interval '30 days');
  update public.vg_admin_logins set redeemed_at = now() where nonce_hash = l.nonce_hash;
  return jsonb_build_object('ok', true, 'status', 'ok', 'session', raw);
end;
$$;

create or replace function public.vg_admin_session_ok(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
begin
  perform vg_private.require_admin_session(p_session);
  return jsonb_build_object('ok', true, 'linked', public.vz_tg_admin_chat() is not null, 'bot', 'vezu_orders_bot');
end;
$$;

-- ---- admin lists and actions ----

create or replace function public.vg_admin_pending(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
begin
  perform vg_private.require_admin_session(p_session);
  return coalesce((
    select jsonb_agg(vg_private.driver_card_json(d) || jsonb_build_object(
      'created_at', d.created_at, 'updated_at', d.updated_at
    ) order by coalesce((select submitted_at from public.vg_driver_pending p where p.driver_id = d.id), d.updated_at) desc)
    from public.vg_drivers d
    where d.mod_status in ('pending', 'rejected')
       or exists (select 1 from public.vg_driver_pending p where p.driver_id = d.id)
  ), '[]'::jsonb);
end;
$$;

create or replace function public.vg_admin_drivers(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
begin
  perform vg_private.require_admin_session(p_session);
  return coalesce((
    select jsonb_agg(vg_private.driver_card_json(d) || jsonb_build_object(
      'created_at', d.created_at, 'updated_at', d.updated_at
    ) order by d.created_at desc)
    from public.vg_drivers d
  ), '[]'::jsonb);
end;
$$;

create or replace function public.vg_admin_requests(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
begin
  perform vg_private.require_admin_session(p_session);
  perform vg_private.settle_delivered();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'status', r.status, 'city', r.city, 'cargo', r.cargo,
      'tonnage_kg', r.tonnage_kg, 'price_tenge', r.price_tenge,
      'agreed_price', r.agreed_price, 'phone', r.phone,
      'created_at', r.created_at, 'taken_by', r.taken_by,
      'cancel_reason', r.cancel_reason, 'cancelled_by', r.cancelled_by,
      'driver', case when d.id is null then null else jsonb_build_object(
        'id', d.id, 'phone', d.phone, 'plate', d.plate, 'city', d.city
      ) end
    ) order by r.created_at desc)
    from public.vg_requests r
    left join public.vg_drivers d on d.id = r.taken_by
    where r.created_at > now() - interval '7 days'
  ), '[]'::jsonb);
end;
$$;

create or replace function public.vg_admin_decide(
  p_session text, p_driver uuid, p_decide text, p_reason text default null, p_patch jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare patch jsonb;
declare ph text;
declare pl text;
declare city_v text;
declare tons integer;
declare photo text;
begin
  perform vg_private.require_admin_session(p_session);
  select * into d from public.vg_drivers where id = p_driver;
  if not found then raise exception 'no_driver'; end if;
  patch := coalesce(p_patch, '{}'::jsonb);
  if p_decide = 'ok' then
    if patch <> '{}'::jsonb then
      ph := vg_private.norm_phone(coalesce(patch->>'phone', d.phone));
      if ph is null or ph !~ '^77[0-9]{9}$' then raise exception 'bad_phone'; end if;
      if vg_private.pending_phone_taken(d.id, ph) then raise exception 'phone_taken'; end if;
      pl := vg_private.norm_plate(coalesce(patch->>'plate', d.plate));
      city_v := left(trim(coalesce(patch->>'city', d.city, '')), 40);
      if char_length(city_v) < 2 then raise exception 'bad_city'; end if;
      tons := coalesce((patch->>'tonnage_kg')::integer, d.tonnage_kg);
      if tons not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
      photo := nullif(left(trim(coalesce(patch->>'photo_path', '')), 200), '');
      update public.vg_drivers
         set phone = ph, plate = pl, city = city_v, tonnage_kg = tons,
             photo_path = coalesce(photo, photo_path),
             updated_at = now()
       where id = d.id;
      delete from public.vg_driver_pending where driver_id = d.id;
    end if;
    d := vg_private.apply_driver_pending(p_driver);
    return vg_private.driver_card_json(d);
  elsif p_decide in ('no', 'fix') then
    d := vg_private.reject_driver(p_driver, p_reason, p_decide = 'fix');
    return vg_private.driver_card_json(d);
  else
    raise exception 'bad_decide';
  end if;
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
  select * into r from public.vg_requests where id = p_request;
  if not found or r.status <> 'open' then raise exception 'already'; end if;
  select * into d from public.vg_drivers where id = p_driver;
  if not found then raise exception 'no_driver'; end if;
  if d.mod_status is distinct from 'approved' or d.photo_path is null then raise exception 'not_approved'; end if;
  if d.city is distinct from r.city then raise exception 'bad_city'; end if;
  if d.tonnage_kg < r.tonnage_kg then raise exception 'bad_tonnage'; end if;
  price := coalesce(p_price, r.price_tenge);
  if price is null or price < 500 or price > 99999999 then raise exception 'need_price'; end if;
  insert into public.vg_responses (request_id, driver_id, price_tenge, status)
  values (r.id, d.id, price, 'accepted')
  on conflict (request_id, driver_id) do update
    set price_tenge = excluded.price_tenge, status = 'accepted';
  r := vg_private.match_request(r.id, d.id, price);
  return vg_private.job_json(r, true);
end;
$$;

create or replace function public.vg_admin_fix_arm(p_chat bigint, p_driver uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  if public.vz_tg_admin_chat() is distinct from p_chat then return false; end if;
  if not exists (select 1 from public.vg_drivers where id = p_driver) then return false; end if;
  insert into public.vg_admin_fix_wait(chat_id, driver_id, expires_at)
  values (p_chat, p_driver, now() + interval '10 minutes')
  on conflict (chat_id) do update
    set driver_id = excluded.driver_id, expires_at = excluded.expires_at;
  return true;
end;
$$;

create or replace function public.vg_admin_fix_apply(p_chat bigint, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare w public.vg_admin_fix_wait%rowtype;
declare d public.vg_drivers%rowtype;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  if public.vz_tg_admin_chat() is distinct from p_chat then return null; end if;
  delete from public.vg_admin_fix_wait where expires_at < now();
  select * into w from public.vg_admin_fix_wait where chat_id = p_chat;
  if not found then return null; end if;
  delete from public.vg_admin_fix_wait where chat_id = p_chat;
  d := vg_private.reject_driver(w.driver_id, p_reason, true);
  return vg_private.driver_card_json(d);
end;
$$;

-- grants
revoke all on function public.vg_internal_mod_decide(uuid, text, text) from public, anon, authenticated;
revoke all on function public.vg_admin_login_confirm(text, bigint) from public, anon, authenticated;
revoke all on function public.vg_admin_login_from_command(bigint) from public, anon, authenticated;
revoke all on function public.vg_admin_fix_arm(bigint, uuid) from public, anon, authenticated;
revoke all on function public.vg_admin_fix_apply(bigint, text) from public, anon, authenticated;
grant execute on function public.vg_internal_mod_decide(uuid, text, text) to service_role;
grant execute on function public.vg_admin_login_confirm(text, bigint) to service_role;
grant execute on function public.vg_admin_login_from_command(bigint) to service_role;
grant execute on function public.vg_admin_fix_arm(bigint, uuid) to service_role;
grant execute on function public.vg_admin_fix_apply(bigint, text) to service_role;
grant execute on function public.vg_internal_subs_for_job(uuid) to service_role;

revoke all on function public.vg_set_pending_photo(text, text) from public;
revoke all on function public.vg_admin_tg_status() from public;
revoke all on function public.vg_admin_tg_link(text) from public;
revoke all on function public.vg_admin_login_start() from public;
revoke all on function public.vg_admin_login_poll(text) from public;
revoke all on function public.vg_admin_session_ok(text) from public;
revoke all on function public.vg_admin_pending(text) from public;
revoke all on function public.vg_admin_drivers(text) from public;
revoke all on function public.vg_admin_requests(text) from public;
revoke all on function public.vg_admin_decide(text, uuid, text, text, jsonb) from public;
revoke all on function public.vg_admin_assign(text, uuid, uuid, integer) from public;

grant execute on function public.vg_me(text) to anon, authenticated;
grant execute on function public.vg_register_driver(text, text, text, integer, text, text) to anon, authenticated;
grant execute on function public.vg_update_driver(text, text, text, integer, text) to anon, authenticated;
grant execute on function public.vg_set_pending_photo(text, text) to anon, authenticated;
grant execute on function public.vg_take(text, uuid, integer) to anon, authenticated;
grant execute on function public.vg_list_drivers(text, integer) to anon, authenticated;
grant execute on function public.vg_driver_feed(text) to anon, authenticated;
grant execute on function public.vg_admin_tg_status() to anon, authenticated;
grant execute on function public.vg_admin_tg_link(text) to anon, authenticated;
grant execute on function public.vg_admin_login_start() to anon, authenticated;
grant execute on function public.vg_admin_login_poll(text) to anon, authenticated;
grant execute on function public.vg_admin_session_ok(text) to anon, authenticated;
grant execute on function public.vg_admin_pending(text) to anon, authenticated;
grant execute on function public.vg_admin_drivers(text) to anon, authenticated;
grant execute on function public.vg_admin_requests(text) to anon, authenticated;
grant execute on function public.vg_admin_decide(text, uuid, text, text, jsonb) to anon, authenticated;
grant execute on function public.vg_admin_assign(text, uuid, uuid, integer) to anon, authenticated;
