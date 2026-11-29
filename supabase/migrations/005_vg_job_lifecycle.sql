-- Жизненный цикл после сделки: В работе → Доставил → Выполнена, отмена, оценка.
-- У водителя одновременно только одна заявка «В работе».

do $$
declare c name;
begin
  select conname into c from pg_constraint
   where conrelid = 'public.vg_requests'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) ~ 'status' and pg_get_constraintdef(oid) ~ 'open';
  if c is not null then execute format('alter table public.vg_requests drop constraint %I', c); end if;
end $$;
alter table public.vg_requests
  add constraint vg_requests_status_check
  check (status in ('open', 'taken', 'delivered', 'done', 'cancelled'));

alter table public.vg_requests
  add column if not exists delivered_at timestamptz,
  add column if not exists done_at timestamptz,
  add column if not exists cancel_reason text,
  add column if not exists cancelled_by text,
  add column if not exists rating smallint,
  add column if not exists rated_at timestamptz;

alter table public.vg_requests drop constraint if exists vg_requests_cancelled_by_check;
alter table public.vg_requests
  add constraint vg_requests_cancelled_by_check
  check (cancelled_by is null or cancelled_by in ('client', 'driver'));
alter table public.vg_requests drop constraint if exists vg_requests_rating_check;
alter table public.vg_requests
  add constraint vg_requests_rating_check
  check (rating is null or (rating >= 1 and rating <= 5));
alter table public.vg_requests drop constraint if exists vg_requests_cancel_reason_len;
alter table public.vg_requests
  add constraint vg_requests_cancel_reason_len
  check (cancel_reason is null or char_length(cancel_reason) <= 200);

create index if not exists vg_requests_driver_work
  on public.vg_requests (taken_by, status) where status in ('taken', 'delivered');

do $$
declare c name;
begin
  select conname into c from pg_constraint
   where conrelid = 'public.vg_push_jobs'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~ 'kind';
  if c is not null then execute format('alter table public.vg_push_jobs drop constraint %I', c); end if;
end $$;
alter table public.vg_push_jobs
  add constraint vg_push_jobs_kind_check
  check (kind in ('new_request','new_offer','taken','agreed','declined','cancelled','delivered','done','reopened'));

create or replace function vg_private.settle_delivered()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare n integer;
begin
  update public.vg_requests
     set status = 'done', done_at = now()
   where status = 'delivered'
     and delivered_at is not null
     and delivered_at <= now() - interval '24 hours';
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function vg_private.driver_rating(p_driver uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'avg', avg(r.rating)::numeric(3,1),
    'n', count(*)::int
  )
  from public.vg_requests r
  where r.taken_by = p_driver and r.rating is not null;
$$;

create or replace function vg_private.driver_busy(p_driver uuid, p_except uuid default null)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists(
    select 1 from public.vg_requests
     where taken_by = p_driver
       and status in ('taken', 'delivered')
       and (p_except is null or id <> p_except)
  );
$$;

create or replace function vg_private.match_request(p_request uuid, p_driver uuid, p_price integer)
returns public.vg_requests
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare r public.vg_requests%rowtype;
begin
  perform vg_private.settle_delivered();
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
    'rating', r.rating,
    'client_phone', case when include_client then r.phone else null end,
    'driver', case when d.id is null then null else jsonb_build_object(
      'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
      'city', d.city, 'photo_path', d.photo_path,
      'rating_avg', rate->>'avg', 'rating_n', coalesce((rate->>'n')::int, 0)
    ) end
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
  stale boolean;
  offers jsonb;
  out jsonb;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  perform vg_private.settle_delivered();
  select * into r from public.vg_requests where id = p_id and dev_hash = vg_private.sha(p_dev);
  if not found then raise exception 'no_request'; end if;
  stale := r.status = 'open' and r.created_at < now() - interval '24 hours';
  if r.status in ('taken', 'delivered', 'done') then
    out := vg_private.job_json(r, false);
    return out || jsonb_build_object('stale', false);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'price_tenge', x.price_tenge, 'plate', d2.plate,
      'photo_path', d2.photo_path, 'tonnage_kg', d2.tonnage_kg, 'created_at', x.created_at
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
     )
     and not (status = 'open' and created_at <= now() - interval '24 hours')
   order by case status when 'delivered' then 0 when 'taken' then 1 when 'open' then 2 else 3 end, created_at desc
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
     )
   order by case status when 'delivered' then 0 when 'taken' then 1 else 2 end, created_at desc
   limit 1;
  if not found then return null; end if;
  return vg_private.job_json(r, true);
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
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  perform vg_private.settle_delivered();
  work := public.vg_driver_active(p_key);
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
  return jsonb_build_object('feed', feed, 'decisions', decisions, 'work', work);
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
  ), '[]'::jsonb);
end;
$$;

create or replace function public.vg_mark_delivered(p_key text, p_id uuid)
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
  update public.vg_requests
     set status = 'delivered', delivered_at = now()
   where id = p_id and taken_by = d.id and status = 'taken'
  returning * into r;
  if not found then raise exception 'no_request'; end if;
  return vg_private.job_json(r, true);
end;
$$;

create or replace function public.vg_confirm_done(p_dev text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  perform vg_private.settle_delivered();
  update public.vg_requests
     set status = 'done', done_at = now()
   where id = p_id and dev_hash = vg_private.sha(p_dev) and status = 'delivered'
  returning * into r;
  if not found then raise exception 'no_request'; end if;
  return vg_private.job_json(r, false);
end;
$$;

create or replace function public.vg_rate_request(p_dev text, p_id uuid, p_stars integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  if p_stars is null or p_stars < 1 or p_stars > 5 then raise exception 'bad_rating'; end if;
  perform vg_private.settle_delivered();
  update public.vg_requests
     set rating = p_stars, rated_at = now()
   where id = p_id and dev_hash = vg_private.sha(p_dev)
     and status = 'done' and rating is null
  returning * into r;
  if not found then raise exception 'no_request'; end if;
  return vg_private.job_json(r, false);
end;
$$;

-- p_dev для клиента, p_key для водителя. Открытую заявку клиент может отменить без причины.
create or replace function public.vg_cancel_job(p_dev text, p_key text, p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
declare d public.vg_drivers%rowtype;
declare reason text;
declare is_client boolean := false;
declare is_driver boolean := false;
begin
  perform vg_private.settle_delivered();
  select * into r from public.vg_requests where id = p_id;
  if not found then raise exception 'no_request'; end if;
  if p_dev is not null and p_dev ~ '^[A-Za-z0-9_-]{16,80}$' and r.dev_hash = vg_private.sha(p_dev) then
    is_client := true;
  end if;
  if p_key is not null and length(p_key) >= 16 then
    select * into d from public.vg_drivers where key_hash = vg_private.sha(p_key);
    if found and r.taken_by is not null and r.taken_by = d.id then is_driver := true; end if;
  end if;
  if not is_client and not is_driver then raise exception 'forbidden'; end if;

  if r.status = 'open' then
    if not is_client then raise exception 'forbidden'; end if;
    update public.vg_requests set status = 'cancelled', cancelled_by = 'client',
           cancel_reason = nullif(left(trim(coalesce(p_reason, '')), 200), '')
     where id = r.id and status = 'open';
    update public.vg_responses set status = 'declined' where request_id = r.id and status = 'pending';
    return jsonb_build_object('id', r.id, 'status', 'cancelled', 'by', 'client');
  end if;

  if r.status not in ('taken', 'delivered') then raise exception 'already'; end if;
  reason := left(trim(coalesce(p_reason, '')), 200);
  if char_length(reason) < 2 then raise exception 'need_reason'; end if;

  if is_driver then
    update public.vg_requests
       set status = 'open', taken_by = null, agreed_price = null,
           delivered_at = null, cancelled_by = 'driver', cancel_reason = reason
     where id = r.id and status in ('taken', 'delivered');
    update public.vg_responses set status = 'declined'
     where request_id = r.id and driver_id = d.id and status = 'accepted';
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('reopened', r.id, d.id, jsonb_build_object('reason', reason));
    return jsonb_build_object('id', r.id, 'status', 'open', 'by', 'driver', 'cancel_reason', reason);
  end if;

  update public.vg_requests
     set status = 'cancelled', cancelled_by = 'client', cancel_reason = reason
   where id = r.id and status in ('taken', 'delivered');
  return jsonb_build_object('id', r.id, 'status', 'cancelled', 'by', 'client', 'cancel_reason', reason);
end;
$$;

-- Триггеры пуша для новых статусов
create or replace function vg_private.on_request_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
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
    values ('done', NEW.id, NEW.taken_by, jsonb_build_object('auto', OLD.status = 'delivered' and NEW.done_at is not null));
  elsif TG_OP = 'UPDATE' and NEW.status = 'cancelled' and OLD.status is distinct from 'cancelled' then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('cancelled', NEW.id, NEW.taken_by, jsonb_build_object('reason', NEW.cancel_reason, 'by', NEW.cancelled_by));
  end if;
  return NEW;
end;
$$;

-- подписчики: delivered/taken → клиент; done/reopened/cancelled(in work) → водитель (cancelled already handled)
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
  elsif j.kind in ('agreed', 'declined', 'cancelled', 'done') then
    if j.kind = 'cancelled' and (j.payload->>'by') = 'client' then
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
       and d.photo_path is not null;
  else
    subs := '[]'::jsonb;
  end if;
  return coalesce(subs, '[]'::jsonb);
end;
$$;

revoke all on function public.vg_driver_active(text) from public;
revoke all on function public.vg_mark_delivered(text, uuid) from public;
revoke all on function public.vg_confirm_done(text, uuid) from public;
revoke all on function public.vg_rate_request(text, uuid, integer) from public;
revoke all on function public.vg_cancel_job(text, text, uuid, text) from public;
grant execute on function public.vg_driver_active(text) to anon, authenticated;
grant execute on function public.vg_mark_delivered(text, uuid) to anon, authenticated;
grant execute on function public.vg_confirm_done(text, uuid) to anon, authenticated;
grant execute on function public.vg_rate_request(text, uuid, integer) to anon, authenticated;
grant execute on function public.vg_cancel_job(text, text, uuid, text) to anon, authenticated;
grant execute on function public.vg_request_get(text, uuid) to anon, authenticated;
grant execute on function public.vg_client_active(text) to anon, authenticated;
grant execute on function public.vg_driver_feed(text) to anon, authenticated;
grant execute on function public.vg_list_drivers(text, integer) to anon, authenticated;
grant execute on function public.vg_internal_subs_for_job(uuid) to service_role;

-- Автозакрытие через 24 ч после «Доставил», если клиент не подтвердил.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'vg-settle-delivered';
    perform cron.schedule('vg-settle-delivered', '*/15 * * * *', $c$select vg_private.settle_delivered();$c$);
  end if;
exception when others then
  raise notice 'pg_cron schedule skipped';
end $$;
