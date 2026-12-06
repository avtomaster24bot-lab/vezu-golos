-- ВЕЗУ — груз: если водитель отметил доставку, а заказчик не подтвердил за 60 минут —
-- заявка закрывается автоматически (status done, done_note = 'auto: confirm timeout 60m').
-- pg_cron раз в 5 минут + ленивый вызов settle_delivered() в ленте и активных RPC.
-- Занятому водителю не шлём новые заявки в Telegram/Web Push; когда лента снова
-- открывается — досылаем ещё открытые заявки (feed_open).
-- Заявки в статусе taken (водитель так и не нажал «Доставил») этим правилом не трогаются.

alter table public.vg_requests
  add column if not exists done_note text,
  add column if not exists confirm_reminded_at timestamptz;

alter table public.vg_requests drop constraint if exists vg_requests_done_note_len;
alter table public.vg_requests
  add constraint vg_requests_done_note_len
  check (done_note is null or char_length(done_note) <= 80);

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
    'confirm_remind','feed_open'
  ));

-- Когда лента водителя снова открылась — одно уведомление про ещё открытые заявки.
create or replace function vg_private.queue_feed_catchup(p_driver uuid)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare n int;
declare first_id uuid;
begin
  if p_driver is null then return 0; end if;
  if vg_private.driver_busy(p_driver) then return 0; end if;
  select * into d from public.vg_drivers where id = p_driver;
  if not found or d.mod_status is distinct from 'approved' or d.photo_path is null then
    return 0;
  end if;
  select count(*)::int, (array_agg(r.id order by r.created_at desc))[1]
    into n, first_id
    from public.vg_requests r
   where r.status = 'open'
     and r.city = d.city
     and r.tonnage_kg <= d.tonnage_kg
     and r.created_at > now() - interval '24 hours'
     and (d.phone is null or r.phone is null or r.phone <> d.phone);
  if coalesce(n, 0) = 0 or first_id is null then return 0; end if;
  if exists (
    select 1 from public.vg_push_jobs j
     where j.kind = 'feed_open' and j.driver_id = p_driver
       and j.created_at > now() - interval '5 minutes'
  ) then return 0; end if;
  insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
  values ('feed_open', first_id, p_driver, jsonb_build_object('n', n));
  return n;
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
begin
  -- Напоминание заказчику через 20 минут, пока до автозакрытия ещё есть время.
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
  return n;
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
    'created_at', r.created_at, 'delivered_at', r.delivered_at, 'done_at', r.done_at,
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

-- Telegram: не слать новую заявку водителям с незакрытой работой.
create or replace function public.vg_internal_tg_targets(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare j public.vg_push_jobs%rowtype; r public.vg_requests%rowtype; d public.vg_drivers%rowtype;
        chats jsonb; reqs jsonb;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  select * into j from public.vg_push_jobs where id = p_job_id;
  if not found or j.request_id is null then return null; end if;

  if j.kind = 'feed_open' then
    if j.driver_id is null then return null; end if;
    select * into d from public.vg_drivers where id = j.driver_id;
    if not found or not d.tg_notify or d.tg_chat_id is null then
      return jsonb_build_object('mode', 'catchup', 'chats', '[]'::jsonb, 'requests', '[]'::jsonb);
    end if;
    if vg_private.driver_busy(d.id) then
      return jsonb_build_object('mode', 'catchup', 'chats', '[]'::jsonb, 'requests', '[]'::jsonb);
    end if;
    with cand as (
      select r2.*
        from public.vg_requests r2
       where r2.status = 'open'
         and r2.city = d.city
         and r2.tonnage_kg <= d.tonnage_kg
         and r2.created_at > now() - interval '24 hours'
         and (d.phone is null or r2.phone is null or d.phone <> r2.phone)
         and (r2.dev_hash is null or d.tg_dev_hash is distinct from r2.dev_hash)
    ), ins as (
      insert into public.vg_tg_sends (driver_id, request_id)
      select d.id, c.id from cand c
      on conflict (driver_id, request_id) do nothing
      returning request_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id, 'city', c.city, 'tonnage_kg', c.tonnage_kg, 'cargo', c.cargo,
        'price_tenge', c.price_tenge, 'from_addr', c.from_addr, 'to_addr', c.to_addr,
        'route_km', c.route_km, 'created_at', c.created_at
      ) order by c.created_at desc), '[]'::jsonb)
      into reqs
      from cand c join ins on ins.request_id = c.id;
    return jsonb_build_object(
      'mode', 'catchup',
      'chats', jsonb_build_array(jsonb_build_object('driver_id', d.id, 'chat_id', d.tg_chat_id)),
      'requests', coalesce(reqs, '[]'::jsonb)
    );
  end if;

  if j.kind <> 'new_request' then return null; end if;
  select * into r from public.vg_requests where id = j.request_id;
  if not found or r.status <> 'open' or r.created_at < now() - interval '2 hours' then return null; end if;
  with cand as (
    select d2.id, d2.tg_chat_id
      from public.vg_drivers d2
     where d2.tg_notify and d2.tg_chat_id is not null
       and d2.city = r.city
       and d2.tonnage_kg >= r.tonnage_kg
       and d2.photo_path is not null
       and d2.mod_status = 'approved'
       and (d2.phone is null or r.phone is null or d2.phone <> r.phone)
       and (r.dev_hash is null or d2.tg_dev_hash is distinct from r.dev_hash)
       and not exists (select 1 from public.vg_push_subs s where s.driver_id = d2.id and r.dev_hash is not null and s.dev_hash = r.dev_hash)
       and (select count(*) from public.vg_tg_sends t where t.driver_id = d2.id and t.created_at > now() - interval '1 hour') < 30
       and not vg_private.driver_busy(d2.id)
  ), ins as (
    insert into public.vg_tg_sends (driver_id, request_id)
    select c.id, r.id from cand c
    on conflict (driver_id, request_id) do nothing
    returning driver_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('driver_id', c.id, 'chat_id', c.tg_chat_id)), '[]'::jsonb)
    into chats
    from cand c join ins on ins.driver_id = c.id;
  return jsonb_build_object(
    'request', jsonb_build_object(
      'id', r.id, 'city', r.city, 'tonnage_kg', r.tonnage_kg, 'cargo', r.cargo,
      'price_tenge', r.price_tenge, 'from_addr', r.from_addr, 'to_addr', r.to_addr,
      'route_km', r.route_km, 'created_at', r.created_at),
    'chats', chats);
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
  if j.kind in ('new_offer', 'taken', 'delivered', 'reopened', 'confirm_remind') then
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
  if not found or j.request_id is null or j.kind not in ('new_offer', 'taken', 'delivered', 'reopened', 'confirm_remind') then return null; end if;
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
      'cancel_reason', r.cancel_reason));
end;
$$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'vg-settle-delivered';
    perform cron.schedule('vg-settle-delivered', '*/5 * * * *', $c$select vg_private.settle_delivered();$c$);
  end if;
exception when others then
  raise notice 'pg_cron schedule skipped';
end $$;
