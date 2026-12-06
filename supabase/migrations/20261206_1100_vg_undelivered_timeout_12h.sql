-- Если водитель взял заявку и за 12 часов не нажал «Доставил»,
-- заявка закрывается как expired (не done), пометка 'auto: not delivered 12h'.
-- Строка сохраняется. Лента водителя открывается снова.
-- До включения: реальных (не Тестополь) заявок status=taken старше 12 ч не было;
-- в Тестополь-ВЕЗУ была 1 тестовая (2180a258-…, взята 2026-11-29).
-- Заказы vz_* (в том числе 993d7667…) не затрагиваются.

alter table public.vg_requests
  add column if not exists taken_at timestamptz,
  add column if not exists expired_at timestamptz;

create index if not exists vg_requests_taken_at
  on public.vg_requests (taken_at) where status = 'taken';

-- Backfill taken_at from the 'taken' push job, else accepted offer, else created_at.
update public.vg_requests r
   set taken_at = coalesce(
     (select min(j.created_at) from public.vg_push_jobs j where j.request_id = r.id and j.kind = 'taken'),
     (select min(x.updated_at) from public.vg_responses x
       where x.request_id = r.id and x.driver_id = r.taken_by and x.status = 'accepted'),
     r.created_at
   )
 where r.status in ('taken', 'delivered', 'done', 'cancelled')
   and r.taken_by is not null
   and r.taken_at is null;

alter table public.vg_requests drop constraint if exists vg_requests_status_check;
alter table public.vg_requests
  add constraint vg_requests_status_check
  check (status in ('open', 'taken', 'delivered', 'done', 'cancelled', 'expired'));

do $$
declare c name;
begin
  select conname into c from pg_constraint
   where conrelid = 'public.vg_push_jobs'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) ~ 'kind';
  if c is not null then execute format('alter table public.vg_push_jobs drop constraint %I', c); end if;
end $$;
alter table public.vg_push_jobs
  add constraint vg_push_jobs_kind_check
  check (kind in (
    'new_request','new_offer','taken','agreed','declined','cancelled',
    'delivered','done','reopened','mod_approved','mod_rejected',
    'confirm_remind','feed_open','support_reply','profile_ok','profile_no','fix_request',
    'expired'
  ));

create table if not exists public.vg_admin_notices (
  id bigserial primary key,
  kind text not null,
  request_id uuid,
  driver_id uuid,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  delivered boolean not null default false,
  simulated boolean not null default false
);
revoke all on table public.vg_admin_notices from public, anon, authenticated;
grant select, insert, update on table public.vg_admin_notices to service_role;
grant usage, select on sequence public.vg_admin_notices_id_seq to service_role;

create or replace function vg_private.vg_requests_taken_at()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if TG_OP = 'INSERT' then
    if NEW.status = 'taken' then
      NEW.taken_at := coalesce(NEW.taken_at, now());
    end if;
    return NEW;
  end if;
  if NEW.status = 'taken' and OLD.status is distinct from 'taken' then
    NEW.taken_at := coalesce(NEW.taken_at, now());
  elsif NEW.status = 'open' and OLD.status in ('taken', 'delivered') then
    NEW.taken_at := null;
  end if;
  return NEW;
end;
$$;

drop trigger if exists vg_requests_taken_at on public.vg_requests;
create trigger vg_requests_taken_at
  before insert or update of status on public.vg_requests
  for each row execute function vg_private.vg_requests_taken_at();

-- Админу в Telegram, кроме тестового города (там только запись-симуляция).
create or replace function vg_private.notify_admin_undelivered(p_request uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
declare u text;
declare sec text;
declare simulate boolean;
begin
  select * into r from public.vg_requests where id = p_request;
  if not found then return; end if;
  simulate := r.city is not distinct from 'Тестополь-ВЕЗУ';
  insert into public.vg_admin_notices (kind, request_id, driver_id, payload, simulated, delivered)
  values (
    'undelivered_12h', r.id, r.taken_by,
    jsonb_build_object('city', r.city, 'cargo', r.cargo, 'note', 'auto: not delivered 12h'),
    simulate, false
  );
  if simulate then
    update public.vg_admin_notices
       set delivered = false
     where request_id = r.id and kind = 'undelivered_12h' and simulated
       and created_at > now() - interval '1 minute';
    return;
  end if;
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
            jsonb_build_object('type', 'vg_undelivered', 'request', p_request),
            jsonb_build_object('Content-Type', 'application/json', 'x-vz-notify', sec);
    update public.vg_admin_notices
       set delivered = true
     where request_id = p_request and kind = 'undelivered_12h' and not simulated
       and created_at > now() - interval '1 minute';
  exception when others then null;
  end;
end;
$$;

create or replace function vg_private.settle_delivered()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare n integer := 0;
declare n_remind integer := 0;
declare n_exp integer := 0;
begin
  with due as (
    update public.vg_requests
       set confirm_reminded_at = now()
     where status = 'delivered'
       and delivered_at is not null
       and delivered_at <= now() - interval '20 minutes'
       and delivered_at > now() - interval '60 minutes'
       and confirm_reminded_at is null
    returning id, taken_by
  )
  insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
  select 'confirm_remind', due.id, due.taken_by, jsonb_build_object('remind', true)
    from due;
  get diagnostics n_remind = row_count;

  update public.vg_requests
     set status = 'done',
         done_at = now(),
         done_note = 'auto: confirm timeout 60m'
   where status = 'delivered'
     and delivered_at is not null
     and delivered_at <= now() - interval '60 minutes';
  get diagnostics n = row_count;

  update public.vg_requests
     set status = 'expired',
         expired_at = now(),
         done_note = 'auto: not delivered 12h',
         cancel_reason = coalesce(cancel_reason, 'auto: not delivered 12h')
   where status = 'taken'
     and taken_at is not null
     and taken_at <= now() - interval '12 hours';
  get diagnostics n_exp = row_count;

  return n + n_exp;
end;
$$;

create or replace function vg_private.job_json(r public.vg_requests, include_client boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare rate jsonb;
begin
  if r.taken_by is not null then
    select * into d from public.vg_drivers where id = r.taken_by;
    rate := vg_private.driver_rating(r.taken_by);
  end if;
  return jsonb_build_object(
    'id', r.id, 'status', r.status, 'tonnage_kg', r.tonnage_kg, 'city', r.city,
    'cargo', r.cargo, 'price_tenge', r.price_tenge, 'agreed_price', r.agreed_price,
    'created_at', r.created_at, 'taken_at', r.taken_at,
    'delivered_at', r.delivered_at, 'done_at', r.done_at, 'expired_at', r.expired_at,
    'cancel_reason', r.cancel_reason, 'cancelled_by', r.cancelled_by,
    'done_note', r.done_note, 'rating', r.rating,
    'client_phone', case when include_client then r.phone else null end,
    'driver', case when d.id is null then null else jsonb_build_object(
      'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
      'city', d.city, 'photo_path', d.photo_path,
      'rating_avg', rate->>'avg', 'rating_n', coalesce((rate->>'n')::int, 0)
    ) end
  );
end;
$$;

create or replace function vg_private.on_request_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
begin
  if TG_OP = 'INSERT' and NEW.status = 'open' then
    insert into public.vg_push_jobs (kind, request_id, payload)
    values ('new_request', NEW.id, jsonb_build_object(
      'city', NEW.city, 'tonnage_kg', NEW.tonnage_kg, 'cargo', NEW.cargo, 'price_tenge', NEW.price_tenge
    ));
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
  if r.status in ('taken', 'delivered', 'done', 'expired') then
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

create or replace function public.vg_client_active(p_dev text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare rid uuid;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  perform vg_private.settle_delivered();
  select id into rid from public.vg_requests
   where dev_hash = vg_private.sha(p_dev)
     and (
       status in ('open', 'taken', 'delivered')
       or (status = 'done' and (rating is null) and coalesce(done_at, created_at) > now() - interval '24 hours')
       or (status = 'expired' and coalesce(done_note, '') = 'auto: not delivered 12h'
           and coalesce(expired_at, created_at) > now() - interval '24 hours')
     )
     and not (status = 'open' and created_at <= now() - interval '24 hours')
   order by case status when 'expired' then 0 when 'delivered' then 1 when 'taken' then 2 when 'open' then 3 else 4 end, created_at desc
   limit 1;
  if rid is null then return null; end if;
  return public.vg_request_get(p_dev, rid);
end;
$$;

create or replace function public.vg_driver_active(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare r public.vg_requests%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  perform vg_private.settle_delivered();
  select * into r from public.vg_requests
   where taken_by = d.id
     and (
       status in ('taken', 'delivered')
       or (status = 'done' and coalesce(done_at, created_at) > now() - interval '24 hours')
       or (status = 'expired' and coalesce(done_note, '') = 'auto: not delivered 12h'
           and coalesce(expired_at, taken_at, created_at) > now() - interval '24 hours')
     )
   order by case status when 'expired' then 0 when 'delivered' then 1 when 'taken' then 2 else 3 end, created_at desc
   limit 1;
  if not found then return null; end if;
  return vg_private.job_json(r, true);
end;
$$;

create or replace function public.vg_internal_subs_for_job(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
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
  if j.kind in ('new_offer', 'taken', 'delivered', 'reopened', 'confirm_remind', 'expired') then
    select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
      into subs from public.vg_push_subs s where r.id is not null and s.dev_hash = r.dev_hash;
  elsif j.kind in ('agreed', 'declined', 'cancelled', 'done', 'mod_approved', 'mod_rejected', 'feed_open') then
    if j.kind in ('mod_approved', 'mod_rejected', 'feed_open') then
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
       and r.status = 'open'
       and d.city = r.city
       and d.tonnage_kg >= r.tonnage_kg
       and d.photo_path is not null
       and d.mod_status = 'approved'
       and (r.dev_hash is null or s.dev_hash is distinct from r.dev_hash)
       and (d.phone is null or r.phone is null or d.phone <> r.phone)
       and not vg_private.driver_busy(d.id);
  else
    subs := '[]'::jsonb;
  end if;
  return coalesce(subs, '[]'::jsonb);
end;
$$;

create or replace function public.vg_internal_tgc_target(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare j public.vg_push_jobs%rowtype; r public.vg_requests%rowtype; c public.vg_client_tg%rowtype;
        o public.vg_responses%rowtype; d public.vg_drivers%rowtype; key text; n int; got bigint;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  select * into j from public.vg_push_jobs where id = p_job_id;
  if not found or j.request_id is null or j.kind not in ('new_offer', 'taken', 'delivered', 'reopened', 'confirm_remind', 'expired') then return null; end if;
  select * into r from public.vg_requests where id = j.request_id;
  if not found or r.dev_hash is null then return null; end if;
  select * into c from public.vg_client_tg where dev_hash = r.dev_hash and notify;
  if not found then return null; end if;
  if j.driver_id is not null then select * into d from public.vg_drivers where id = j.driver_id; end if;
  if j.kind = 'new_offer' then
    if r.status <> 'open' then return null; end if;
    select * into o from public.vg_responses
     where request_id = r.id and driver_id = j.driver_id and status = 'pending'
     order by updated_at desc limit 1;
    if not found then return null; end if;
    key := 'offer:' || o.id || ':' || extract(epoch from o.updated_at)::text;
  elsif j.kind = 'taken' then
    key := 'taken:' || r.id || ':' || coalesce(r.taken_by::text, '');
  elsif j.kind = 'delivered' then
    key := 'delivered:' || r.id;
  elsif j.kind = 'confirm_remind' then
    if r.status <> 'delivered' then return null; end if;
    key := 'confirm_remind:' || r.id;
  elsif j.kind = 'expired' then
    if r.status <> 'expired' then return null; end if;
    key := 'expired:' || r.id;
  else
    key := 'reopened:' || r.id || ':' || j.id;
  end if;
  select count(*) into n from public.vg_client_tg_sends where dev_hash = r.dev_hash and created_at > now() - interval '1 hour';
  if n >= 60 then return null; end if;
  insert into public.vg_client_tg_sends (dedupe, dev_hash, request_id, kind)
  values (key, r.dev_hash, r.id, j.kind)
  on conflict (dedupe) do nothing
  returning id into got;
  if got is null then return null; end if;
  return jsonb_build_object(
    'send_id', got, 'chat_id', c.chat_id, 'kind', j.kind,
    'price', coalesce(o.price_tenge, r.agreed_price, (j.payload->>'price_tenge')::int),
    'driver', case when d.id is null then null else jsonb_build_object(
      'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
      'phone', case when j.kind in ('taken', 'delivered', 'confirm_remind') then d.phone else null end) end,
    'request', jsonb_build_object('id', r.id, 'city', r.city, 'tonnage_kg', r.tonnage_kg, 'cargo', r.cargo,
      'price_tenge', r.price_tenge, 'from_addr', r.from_addr, 'to_addr', r.to_addr, 'route_km', r.route_km,
      'cancel_reason', r.cancel_reason, 'done_note', r.done_note));
end;
$$;
