-- ВЕЗУ — груз: поддержка, заявки на изменение профиля, «Исправить» с видимым запросом, полные права админа.
-- Только добавления: новые таблицы/колонки/RPC. Из существующих функций переопределены
-- только vg_admin_decide (ветка fix) и vg_admin_fix_apply (то же самое для Telegram).

-- ---------- журнал админа ----------
create table if not exists public.vg_admin_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  action text not null,
  target_type text,
  target_id text,
  before jsonb,
  after jsonb,
  note text
);
create index if not exists vg_admin_log_at on public.vg_admin_log (at desc);
alter table public.vg_admin_log enable row level security;
revoke all on table public.vg_admin_log from public, anon, authenticated;
revoke all on sequence public.vg_admin_log_id_seq from public, anon, authenticated;

create or replace function vg_private.admin_log(p_action text, p_type text, p_id text, p_before jsonb, p_after jsonb, p_note text default null)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  insert into public.vg_admin_log(action, target_type, target_id, before, after, note)
  values (p_action, p_type, p_id, p_before, p_after, left(p_note, 400));
end;
$$;

-- ---------- новые поля водителя ----------
alter table public.vg_drivers
  add column if not exists name text,
  add column if not exists car text,
  add column if not exists blocked boolean not null default false,
  add column if not exists blocked_reason text;
alter table public.vg_drivers drop constraint if exists vg_drivers_name_len;
alter table public.vg_drivers add constraint vg_drivers_name_len check (name is null or char_length(name) <= 60);
alter table public.vg_drivers drop constraint if exists vg_drivers_car_len;
alter table public.vg_drivers add constraint vg_drivers_car_len check (car is null or char_length(car) <= 60);

-- админ может отменить заявку
alter table public.vg_requests drop constraint if exists vg_requests_cancelled_by_check;
alter table public.vg_requests add constraint vg_requests_cancelled_by_check
  check (cancelled_by is null or cancelled_by in ('client', 'driver', 'admin'));

-- ---------- запросы «исправить» ----------
create table if not exists public.vg_fix_requests (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.vg_drivers(id) on delete cascade,
  comment text not null,
  status text not null default 'open' check (status in ('open', 'answered', 'cancelled')),
  created_at timestamptz not null default now(),
  answered_at timestamptz
);
create index if not exists vg_fix_requests_driver on public.vg_fix_requests (driver_id, status);
alter table public.vg_fix_requests enable row level security;
revoke all on table public.vg_fix_requests from public, anon, authenticated;

-- ---------- заявки на изменение профиля ----------
create table if not exists public.vg_profile_changes (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.vg_drivers(id) on delete cascade,
  fields jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'superseded')),
  fix_id uuid references public.vg_fix_requests(id) on delete set null,
  admin_comment text,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  seen_at timestamptz
);
create unique index if not exists vg_profile_changes_one_pending on public.vg_profile_changes (driver_id) where status = 'pending';
create index if not exists vg_profile_changes_driver on public.vg_profile_changes (driver_id, created_at desc);
alter table public.vg_profile_changes enable row level security;
revoke all on table public.vg_profile_changes from public, anon, authenticated;

-- ---------- поддержка ----------
create table if not exists public.vg_support_threads (
  id uuid primary key default gen_random_uuid(),
  dev_hash text not null unique,
  driver_id uuid references public.vg_drivers(id) on delete set null,
  role text not null default 'client' check (role in ('driver', 'client')),
  created_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  last_text text,
  admin_unread integer not null default 0
);
create table if not exists public.vg_support (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.vg_support_threads(id) on delete cascade,
  dir text not null check (dir in ('in', 'out')),
  body text not null check (char_length(body) between 1 and 2000),
  request_id uuid references public.vg_requests(id) on delete set null,
  via text not null default 'app',
  tg_msg_id bigint,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists vg_support_thread_time on public.vg_support (thread_id, created_at);
create index if not exists vg_support_tg on public.vg_support (tg_msg_id) where tg_msg_id is not null;
alter table public.vg_support_threads enable row level security;
alter table public.vg_support enable row level security;
revoke all on table public.vg_support_threads from public, anon, authenticated;
revoke all on table public.vg_support from public, anon, authenticated;

-- ---------- виды push-задач (объединяем с тем, что уже разрешено) ----------
do $$
declare c name; def text; kinds text[]; want text[] := array['support_reply', 'profile_ok', 'profile_no', 'fix_request']; k text;
begin
  select conname, pg_get_constraintdef(oid) into c, def from pg_constraint
   where conrelid = 'public.vg_push_jobs'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~ 'kind';
  select coalesce(array_agg(m[1]), '{}') into kinds from regexp_matches(coalesce(def, ''), '''([a-z_]+)''::text', 'g') as m;
  foreach k in array want loop
    if not (k = any(kinds)) then kinds := kinds || k; end if;
  end loop;
  if c is not null then execute format('alter table public.vg_push_jobs drop constraint %I', c); end if;
  execute 'alter table public.vg_push_jobs add constraint vg_push_jobs_kind_check check (kind in (' ||
    (select string_agg(quote_literal(x), ',') from unnest(kinds) x) || '))';
end $$;

-- ---------- уведомление админа в Telegram (через vz-tg) ----------
create or replace function vg_private.tg_notify_admin(p_body jsonb)
returns void language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare u text; sec text;
begin
  if to_regproc('net.http_post') is null then return; end if;
  select value into u from public.vz_settings where key = 'tg_fn_url';
  if coalesce(u, '') = '' then u := 'https://sfgrwquitlnzlkyzashb.supabase.co/functions/v1/vz-tg'; end if;
  begin
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into sec using 'vz_tg_notify_secret';
  exception when others then sec := null;
  end;
  if sec is null or sec = '' then return; end if;
  begin
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 5000)'
      using u, p_body, jsonb_build_object('Content-Type', 'application/json', 'x-vz-notify', sec);
  exception when others then null;
  end;
end;
$$;

create or replace function vg_private.is_test_driver(p_driver uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce((select city = 'Тестополь-ВЕЗУ' from public.vg_drivers where id = p_driver), false);
$$;

-- ---------- «Исправить»: видимый запрос водителю ----------
create or replace function vg_private.request_fix(p_driver uuid, p_reason text)
returns public.vg_drivers language plpgsql security definer set search_path = pg_catalog, public, vg_private as $$
declare d public.vg_drivers%rowtype; reason text; fid uuid;
begin
  reason := left(trim(coalesce(p_reason, '')), 400);
  if char_length(reason) < 2 then reason := 'Нужно исправить данные или фото машины и отправить ещё раз.'; end if;
  update public.vg_drivers
     set mod_status = case when mod_status = 'approved' then 'approved' else 'rejected' end,
         mod_reason = reason, mod_at = now(), updated_at = now()
   where id = p_driver returning * into d;
  if not found then raise exception 'no_driver'; end if;
  delete from public.vg_driver_pending where driver_id = p_driver;
  update public.vg_fix_requests set status = 'cancelled' where driver_id = p_driver and status = 'open';
  insert into public.vg_fix_requests(driver_id, comment) values (p_driver, reason) returning id into fid;
  insert into public.vg_push_jobs (kind, driver_id, payload)
  values ('fix_request', p_driver, jsonb_build_object('fix_id', fid, 'reason', reason));
  perform vg_private.admin_log('fix_request', 'driver', p_driver::text, null, jsonb_build_object('comment', reason));
  return d;
end;
$$;

-- водитель ответил (снова отправил карточку) — запрос закрывается
create or replace function vg_private.fix_answered()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare did uuid;
begin
  if TG_TABLE_NAME = 'vg_drivers' then
    if NEW.mod_status = 'pending' and OLD.mod_status is distinct from 'pending' then did := NEW.id; end if;
  else
    did := NEW.driver_id;
  end if;
  if did is not null then
    update public.vg_fix_requests set status = 'answered', answered_at = now() where driver_id = did and status = 'open';
  end if;
  return NEW;
end;
$$;
drop trigger if exists vg_drivers_fix_answered on public.vg_drivers;
create trigger vg_drivers_fix_answered after update of mod_status on public.vg_drivers
  for each row execute function vg_private.fix_answered();
drop trigger if exists vg_pending_fix_answered on public.vg_driver_pending;
create trigger vg_pending_fix_answered after insert or update on public.vg_driver_pending
  for each row execute function vg_private.fix_answered();

create or replace function public.vg_admin_decide(
  p_session text, p_driver uuid, p_decide text, p_reason text default null, p_patch jsonb default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare d public.vg_drivers%rowtype;
declare patch jsonb; ph text; pl text; city_v text; tons integer; photo text;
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
             photo_path = coalesce(photo, photo_path), updated_at = now()
       where id = d.id;
      delete from public.vg_driver_pending where driver_id = d.id;
    end if;
    d := vg_private.apply_driver_pending(p_driver);
    perform vg_private.admin_log('driver_approve', 'driver', p_driver::text, null, null);
    return vg_private.driver_card_json(d);
  elsif p_decide = 'fix' then
    d := vg_private.request_fix(p_driver, p_reason);
    return vg_private.driver_card_json(d);
  elsif p_decide = 'no' then
    d := vg_private.reject_driver(p_driver, p_reason, false);
    perform vg_private.admin_log('driver_reject', 'driver', p_driver::text, null, jsonb_build_object('reason', p_reason));
    return vg_private.driver_card_json(d);
  else
    raise exception 'bad_decide';
  end if;
end;
$$;

create or replace function public.vg_admin_fix_apply(p_chat bigint, p_reason text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, vg_private as $$
declare w public.vg_admin_fix_wait%rowtype; d public.vg_drivers%rowtype;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  if public.vz_tg_admin_chat() is distinct from p_chat then return null; end if;
  delete from public.vg_admin_fix_wait where expires_at < now();
  select * into w from public.vg_admin_fix_wait where chat_id = p_chat;
  if not found then return null; end if;
  delete from public.vg_admin_fix_wait where chat_id = p_chat;
  d := vg_private.request_fix(w.driver_id, p_reason);
  return vg_private.driver_card_json(d);
end;
$$;

-- ---------- профиль водителя: чтение и заявка на изменение ----------
create or replace function vg_private.profile_json(d public.vg_drivers)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, vg_private as $$
declare pc public.vg_profile_changes%rowtype; lc public.vg_profile_changes%rowtype; fx public.vg_fix_requests%rowtype;
begin
  select * into pc from public.vg_profile_changes where driver_id = d.id and status = 'pending';
  select * into lc from public.vg_profile_changes where driver_id = d.id and status in ('approved', 'rejected') order by decided_at desc limit 1;
  select * into fx from public.vg_fix_requests where driver_id = d.id and status = 'open' order by created_at desc limit 1;
  return jsonb_build_object(
    'id', d.id, 'name', d.name, 'car', d.car, 'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
    'city', d.city, 'photo_path', d.photo_path, 'mod_status', d.mod_status, 'blocked', d.blocked,
    'pending', case when pc.id is null then null else jsonb_build_object('id', pc.id, 'fields', pc.fields, 'at', pc.created_at) end,
    'last', case when lc.id is null then null else jsonb_build_object('id', lc.id, 'status', lc.status, 'comment', lc.admin_comment, 'fields', lc.fields, 'at', lc.decided_at, 'seen', lc.seen_at is not null) end,
    'fix', case when fx.id is null then null else jsonb_build_object('id', fx.id, 'comment', fx.comment, 'at', fx.created_at) end
  );
end;
$$;

create or replace function public.vg_profile_get(p_key text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare d public.vg_drivers%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  return vg_private.profile_json(d);
end;
$$;

create or replace function public.vg_profile_seen(p_key text, p_id uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare d public.vg_drivers%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  update public.vg_profile_changes set seen_at = now() where id = p_id and driver_id = d.id and seen_at is null;
  return true;
end;
$$;

create or replace function public.vg_profile_change_submit(p_key text, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare d public.vg_drivers%rowtype; f jsonb := '{}'::jsonb; v text; ph text; n int; fid uuid; cid uuid;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  if d.mod_status is distinct from 'approved' then raise exception 'not_approved'; end if;
  select count(*) into n from public.vg_profile_changes where driver_id = d.id and created_at > now() - interval '1 day';
  if n >= 12 then raise exception 'rate_limited'; end if;
  p_fields := coalesce(p_fields, '{}'::jsonb);
  if p_fields ? 'name' then
    v := left(trim(coalesce(p_fields->>'name', '')), 60);
    if v is distinct from coalesce(d.name, '') then f := f || jsonb_build_object('name', v); end if;
  end if;
  if p_fields ? 'car' then
    v := left(trim(coalesce(p_fields->>'car', '')), 60);
    if v is distinct from coalesce(d.car, '') then f := f || jsonb_build_object('car', v); end if;
  end if;
  if p_fields ? 'phone' then
    ph := vg_private.norm_phone(p_fields->>'phone');
    if ph is null or ph !~ '^77[0-9]{9}$' then raise exception 'bad_phone'; end if;
    if ph is distinct from d.phone then
      if vg_private.pending_phone_taken(d.id, ph) then raise exception 'phone_taken'; end if;
      f := f || jsonb_build_object('phone', ph);
    end if;
  end if;
  if p_fields ? 'plate' then
    v := vg_private.norm_plate(p_fields->>'plate');
    if v is distinct from d.plate then f := f || jsonb_build_object('plate', v); end if;
  end if;
  if p_fields ? 'tonnage_kg' then
    if (p_fields->>'tonnage_kg')::integer not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
    if (p_fields->>'tonnage_kg')::integer is distinct from d.tonnage_kg then f := f || jsonb_build_object('tonnage_kg', (p_fields->>'tonnage_kg')::integer); end if;
  end if;
  if p_fields ? 'city' then
    v := left(trim(coalesce(p_fields->>'city', '')), 40);
    if char_length(v) < 2 then raise exception 'bad_city'; end if;
    if v is distinct from d.city then f := f || jsonb_build_object('city', v); end if;
  end if;
  if p_fields ? 'photo_path' and coalesce(p_fields->>'photo_path', '') <> '' then
    v := left(trim(p_fields->>'photo_path'), 200);
    if v !~ ('^' || d.id::text || '/c-[0-9]+\.jpg$') then raise exception 'bad_photo'; end if;
    f := f || jsonb_build_object('photo_path', v);
  end if;
  if f = '{}'::jsonb then raise exception 'no_changes'; end if;
  update public.vg_profile_changes set status = 'superseded', decided_at = now() where driver_id = d.id and status = 'pending';
  select id into fid from public.vg_fix_requests where driver_id = d.id and status = 'open' order by created_at desc limit 1;
  insert into public.vg_profile_changes(driver_id, fields, fix_id) values (d.id, f, fid) returning id into cid;
  if fid is not null then
    update public.vg_fix_requests set status = 'answered', answered_at = now() where driver_id = d.id and status = 'open';
  end if;
  if not vg_private.is_test_driver(d.id) then
    perform vg_private.tg_notify_admin(jsonb_build_object('type', 'vg_profile_change', 'change', cid));
  end if;
  return vg_private.profile_json(d);
end;
$$;

-- решение админа по заявке на изменение профиля (общее для панели и Telegram)
create or replace function vg_private.profile_change_decide(p_id uuid, p_decide text, p_comment text, p_edit jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare c public.vg_profile_changes%rowtype; d public.vg_drivers%rowtype; f jsonb; ph text; com text; before jsonb;
begin
  select * into c from public.vg_profile_changes where id = p_id for update;
  if not found then raise exception 'no_change'; end if;
  if c.status <> 'pending' then raise exception 'already'; end if;
  select * into d from public.vg_drivers where id = c.driver_id;
  com := nullif(left(trim(coalesce(p_comment, '')), 400), '');
  if p_decide = 'ok' then
    f := c.fields || coalesce(p_edit, '{}'::jsonb);
    before := jsonb_build_object('name', d.name, 'car', d.car, 'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path);
    if f ? 'phone' then
      ph := vg_private.norm_phone(f->>'phone');
      if ph is null or ph !~ '^77[0-9]{9}$' then raise exception 'bad_phone'; end if;
      if vg_private.pending_phone_taken(d.id, ph) then raise exception 'phone_taken'; end if;
      f := f || jsonb_build_object('phone', ph);
    end if;
    update public.vg_drivers set
      name = case when f ? 'name' then nullif(left(f->>'name', 60), '') else name end,
      car = case when f ? 'car' then nullif(left(f->>'car', 60), '') else car end,
      phone = coalesce(f->>'phone', phone),
      plate = case when f ? 'plate' then vg_private.norm_plate(f->>'plate') else plate end,
      tonnage_kg = coalesce((f->>'tonnage_kg')::integer, tonnage_kg),
      city = coalesce(f->>'city', city),
      photo_path = coalesce(f->>'photo_path', photo_path),
      mod_reason = case when mod_status = 'approved' then null else mod_reason end,
      updated_at = now()
     where id = d.id;
    update public.vg_profile_changes set status = 'approved', admin_comment = com, decided_at = now(), fields = f where id = c.id;
    insert into public.vg_push_jobs (kind, driver_id, payload) values ('profile_ok', d.id, jsonb_build_object('change', c.id, 'comment', com));
    perform vg_private.admin_log('profile_change_approve', 'driver', d.id::text, before, f, com);
  elsif p_decide = 'no' then
    update public.vg_profile_changes set status = 'rejected', admin_comment = com, decided_at = now() where id = c.id;
    insert into public.vg_push_jobs (kind, driver_id, payload) values ('profile_no', d.id, jsonb_build_object('change', c.id, 'comment', com));
    perform vg_private.admin_log('profile_change_reject', 'driver', d.id::text, c.fields, null, com);
  else
    raise exception 'bad_decide';
  end if;
  return jsonb_build_object('ok', true, 'driver', d.id, 'status', case when p_decide = 'ok' then 'approved' else 'rejected' end);
end;
$$;

create or replace function public.vg_admin_profile_change_decide(p_session text, p_id uuid, p_decide text, p_comment text default null, p_edit jsonb default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
begin
  perform vg_private.require_admin_session(p_session);
  return vg_private.profile_change_decide(p_id, p_decide, p_comment, p_edit);
end;
$$;

create or replace function public.vg_internal_profile_change_decide(p_id uuid, p_decide text, p_comment text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, vg_private as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  return vg_private.profile_change_decide(p_id, p_decide, p_comment, null);
end;
$$;

create or replace function public.vg_admin_profile_changes(p_session text, p_status text default 'pending')
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare r jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'status', c.status, 'fields', c.fields, 'created_at', c.created_at, 'decided_at', c.decided_at,
      'admin_comment', c.admin_comment, 'fix_id', c.fix_id,
      'driver', jsonb_build_object('id', d.id, 'name', d.name, 'car', d.car, 'phone', d.phone, 'plate', d.plate,
        'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path)
    ) order by c.created_at desc), '[]'::jsonb)
    into r
    from (select * from public.vg_profile_changes where (p_status is null or status = p_status) order by created_at desc limit 100) c
    join public.vg_drivers d on d.id = c.driver_id;
  return r;
end;
$$;

-- ---------- админ: водители и заявки целиком ----------
create or replace function public.vg_admin_drivers_full(p_session text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare r jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select coalesce(jsonb_agg(((to_jsonb(d) - 'key_hash' - 'tg_chat_id' - 'tg_dev_hash') || jsonb_build_object(
      'tg_bound', d.tg_chat_id is not null and coalesce(d.tg_notify, false),
      'subs', (select count(*) from public.vg_push_subs s where s.driver_id = d.id),
      'rating', vg_private.driver_rating(d.id),
      'pending', (select to_jsonb(p) - 'driver_id' from public.vg_driver_pending p where p.driver_id = d.id),
      'fix', (select jsonb_build_object('id', f.id, 'comment', f.comment, 'at', f.created_at) from public.vg_fix_requests f where f.driver_id = d.id and f.status = 'open' order by f.created_at desc limit 1),
      'change_id', (select c.id from public.vg_profile_changes c where c.driver_id = d.id and c.status = 'pending')
    )) order by d.created_at desc), '[]'::jsonb)
    into r from public.vg_drivers d;
  return r;
end;
$$;

create or replace function public.vg_admin_requests_full(p_session text, p_days integer default 14)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare r jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  perform vg_private.settle_delivered();
  select coalesce(jsonb_agg(((to_jsonb(q) - 'dev_hash') || jsonb_build_object(
      'driver', (select jsonb_build_object('id', d.id, 'phone', d.phone, 'plate', d.plate, 'name', d.name) from public.vg_drivers d where d.id = q.taken_by),
      'responses', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'driver_id', x.driver_id, 'price_tenge', x.price_tenge, 'status', x.status,
          'created_at', x.created_at, 'plate', dd.plate, 'phone', dd.phone) order by x.created_at), '[]'::jsonb)
          from public.vg_responses x join public.vg_drivers dd on dd.id = x.driver_id where x.request_id = q.id)
    )) order by q.created_at desc), '[]'::jsonb)
    into r
    from public.vg_requests q
   where q.created_at > now() - make_interval(days => greatest(1, least(coalesce(p_days, 14), 90)))
      or q.status in ('open', 'taken', 'delivered');
  return r;
end;
$$;

create or replace function public.vg_admin_driver_update(p_session text, p_driver uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare d public.vg_drivers%rowtype; k text; allowed text[] := array['name','car','phone','plate','tonnage_kg','city','photo_path','mod_status','mod_reason','paid_until','blocked','blocked_reason'];
        before jsonb; f jsonb; ph text; tg_chat bigint;
begin
  perform vg_private.require_admin_session(p_session);
  select * into d from public.vg_drivers where id = p_driver;
  if not found then raise exception 'no_driver'; end if;
  f := coalesce(p_fields, '{}'::jsonb);
  for k in select jsonb_object_keys(f) loop
    if not (k = any(allowed)) then raise exception 'bad_field'; end if;
  end loop;
  if f = '{}'::jsonb then raise exception 'no_fields'; end if;
  before := to_jsonb(d) - 'key_hash' - 'tg_chat_id' - 'tg_dev_hash';
  if f ? 'phone' then
    ph := vg_private.norm_phone(f->>'phone');
    if ph is null or ph !~ '^77[0-9]{9}$' then raise exception 'bad_phone'; end if;
    if vg_private.pending_phone_taken(d.id, ph) then raise exception 'phone_taken'; end if;
    f := f || jsonb_build_object('phone', ph);
  end if;
  if f ? 'plate' then f := f || jsonb_build_object('plate', vg_private.norm_plate(f->>'plate')); end if;
  if f ? 'photo_path' and coalesce(f->>'photo_path', '') <> '' and (f->>'photo_path') !~ ('^' || d.id::text || '/[A-Za-z0-9._-]+$') then raise exception 'bad_photo'; end if;
  -- блокировка: статус «отклонён» + флаг; снятие блокировки возвращает «одобрен»
  if f ? 'blocked' then
    if (f->>'blocked')::boolean then
      f := f || jsonb_build_object('mod_status', 'rejected', 'mod_reason', coalesce(nullif(trim(coalesce(f->>'blocked_reason', '')), ''), 'Профиль заблокирован администратором'));
    elsif d.blocked and not (f ? 'mod_status') then
      f := f || jsonb_build_object('mod_status', 'approved', 'mod_reason', null, 'blocked_reason', null);
    end if;
  end if;
  update public.vg_drivers set
    name = case when f ? 'name' then nullif(left(f->>'name', 60), '') else name end,
    car = case when f ? 'car' then nullif(left(f->>'car', 60), '') else car end,
    phone = coalesce(f->>'phone', phone),
    plate = case when f ? 'plate' then f->>'plate' else plate end,
    tonnage_kg = coalesce((f->>'tonnage_kg')::integer, tonnage_kg),
    city = case when f ? 'city' then left(trim(f->>'city'), 40) else city end,
    photo_path = case when f ? 'photo_path' then nullif(f->>'photo_path', '') else photo_path end,
    mod_status = coalesce(f->>'mod_status', mod_status),
    mod_reason = case when f ? 'mod_reason' then nullif(left(f->>'mod_reason', 400), '') else mod_reason end,
    mod_at = case when f ? 'mod_status' then now() else mod_at end,
    paid_until = case when f ? 'paid_until' then nullif(f->>'paid_until', '')::timestamptz else paid_until end,
    blocked = coalesce((f->>'blocked')::boolean, blocked),
    blocked_reason = case when f ? 'blocked_reason' then nullif(left(f->>'blocked_reason', 200), '') else blocked_reason end,
    updated_at = now()
   where id = d.id returning * into d;
  if (f ? 'mod_status') and (f->>'mod_status') = 'approved' then
    insert into public.vg_push_jobs (kind, driver_id, payload) values ('mod_approved', d.id, '{}'::jsonb);
  end if;
  perform vg_private.admin_log('driver_update', 'driver', d.id::text, before, f);
  return (to_jsonb(d) - 'key_hash' - 'tg_chat_id' - 'tg_dev_hash');
end;
$$;

create or replace function public.vg_admin_request_update(p_session text, p_request uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare r public.vg_requests%rowtype; k text; cols text[]; f jsonb; sets text; res jsonb; before jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select * into r from public.vg_requests where id = p_request;
  if not found then raise exception 'no_request'; end if;
  f := coalesce(p_fields, '{}'::jsonb);
  select array_agg(column_name::text) into cols from information_schema.columns
   where table_schema = 'public' and table_name = 'vg_requests' and column_name not in ('id', 'dev_hash', 'created_at');
  for k in select jsonb_object_keys(f) loop
    if not (k = any(cols)) then raise exception 'bad_field'; end if;
  end loop;
  if f = '{}'::jsonb then raise exception 'no_fields'; end if;
  if f ? 'phone' then
    f := f || jsonb_build_object('phone', vg_private.norm_phone(f->>'phone'));
  end if;
  if (f->>'status') = 'cancelled' then
    if not (f ? 'cancelled_by') then f := f || jsonb_build_object('cancelled_by', 'admin'); end if;
  end if;
  if (f->>'status') = 'done' and r.done_at is null and not (f ? 'done_at') then f := f || jsonb_build_object('done_at', now()); end if;
  if (f->>'status') = 'delivered' and r.delivered_at is null and not (f ? 'delivered_at') then f := f || jsonb_build_object('delivered_at', now()); end if;
  select string_agg(format('%I = x.%I', key, key), ', ') into sets from jsonb_object_keys(f) as key;
  before := to_jsonb(r) - 'dev_hash';
  execute 'update public.vg_requests q set ' || sets ||
    ' from (select (jsonb_populate_record(null::public.vg_requests, $2)).*) x where q.id = $1 returning to_jsonb(q) - ''dev_hash'''
    into res using p_request, f;
  perform vg_private.admin_log('request_update', 'request', p_request::text, before, f);
  return res;
end;
$$;

create or replace function public.vg_admin_request_action(p_session text, p_request uuid, p_action text, p_arg jsonb default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare r public.vg_requests%rowtype; a jsonb := coalesce(p_arg, '{}'::jsonb); reason text;
begin
  perform vg_private.require_admin_session(p_session);
  select * into r from public.vg_requests where id = p_request;
  if not found then raise exception 'no_request'; end if;
  if p_action = 'cancel' then
    reason := nullif(left(trim(coalesce(a->>'reason', '')), 200), '');
    return public.vg_admin_request_update(p_session, p_request, jsonb_build_object('status', 'cancelled', 'cancelled_by', 'admin', 'cancel_reason', coalesce(reason, 'Отменено администратором')));
  elsif p_action = 'close' then
    return public.vg_admin_request_update(p_session, p_request, jsonb_build_object('status', 'done'));
  elsif p_action = 'reopen' then
    return public.vg_admin_request_update(p_session, p_request,
      jsonb_build_object('status', 'open', 'taken_by', null, 'agreed_price', null, 'cancel_reason', null, 'cancelled_by', null, 'delivered_at', null, 'done_at', null));
  elsif p_action = 'reassign' then
    if (a->>'driver') is null then raise exception 'no_driver'; end if;
    if r.status = 'open' then
      return public.vg_admin_assign(p_session, p_request, (a->>'driver')::uuid, nullif(a->>'price', '')::integer);
    end if;
    return public.vg_admin_request_update(p_session, p_request,
      jsonb_build_object('taken_by', (a->>'driver')::uuid) ||
      case when nullif(a->>'price', '') is not null then jsonb_build_object('agreed_price', (a->>'price')::integer) else '{}'::jsonb end);
  end if;
  raise exception 'bad_action';
end;
$$;

create or replace function public.vg_admin_response_update(p_session text, p_response uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare x public.vg_responses%rowtype; f jsonb := coalesce(p_fields, '{}'::jsonb); k text; before jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select * into x from public.vg_responses where id = p_response;
  if not found then raise exception 'no_response'; end if;
  for k in select jsonb_object_keys(f) loop
    if k not in ('price_tenge', 'status') then raise exception 'bad_field'; end if;
  end loop;
  if f = '{}'::jsonb then raise exception 'no_fields'; end if;
  before := to_jsonb(x);
  update public.vg_responses set
    price_tenge = coalesce((f->>'price_tenge')::integer, price_tenge),
    status = coalesce(f->>'status', status)
   where id = x.id returning * into x;
  perform vg_private.admin_log('response_update', 'response', x.id::text, before, f);
  return to_jsonb(x);
end;
$$;

create or replace function public.vg_admin_consents(p_session text, p_limit integer default 200)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare r jsonb; tot jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select coalesce(jsonb_agg(jsonb_build_object('who', left(c.dev_hash, 10), 'version', c.version, 'at', c.accepted_at,
      'source', c.source, 'ua', left(coalesce(c.user_agent, ''), 90)) order by c.accepted_at desc), '[]'::jsonb)
    into r from (select * from public.vg_consents order by accepted_at desc limit greatest(1, least(coalesce(p_limit, 200), 500))) c;
  select jsonb_build_object('total', (select count(*) from public.vg_consents),
      'by_version', coalesce((select jsonb_object_agg(v.version, v.n) from (select version, count(*) n from public.vg_consents group by version) v), '{}'::jsonb))
    into tot;
  return jsonb_build_object('rows', r, 'summary', tot);
end;
$$;

create or replace function public.vg_admin_log_list(p_session text, p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare r jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select coalesce(jsonb_agg(to_jsonb(l) order by l.at desc), '[]'::jsonb) into r
    from (select * from public.vg_admin_log order by at desc limit greatest(1, least(coalesce(p_limit, 100), 300))) l;
  return r;
end;
$$;

-- ---------- поддержка ----------
create or replace function vg_private.support_thread_json(p_thread uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'dir', m.dir, 'body', m.body, 'at', m.created_at,
      'request_id', m.request_id, 'via', m.via, 'read', m.read_at is not null) order by m.created_at), '[]'::jsonb)
  from (select * from public.vg_support where thread_id = p_thread order by created_at desc limit 60) m;
$$;

create or replace function public.vg_support_send(p_dev text, p_key text default null, p_body text default null, p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare dh text; body text; d public.vg_drivers%rowtype; t public.vg_support_threads%rowtype; mid uuid; req uuid; n int; is_test boolean;
begin
  dh := vg_private.client_dev(p_dev);
  body := left(trim(coalesce(p_body, '')), 2000);
  if char_length(body) < 2 then raise exception 'bad_text'; end if;
  if p_key is not null and p_key ~ '^[A-Za-z0-9_-]{32,64}$' then
    select * into d from public.vg_drivers where key_hash = vg_private.sha(p_key);
  end if;
  select * into t from public.vg_support_threads where dev_hash = dh;
  if not found then
    insert into public.vg_support_threads(dev_hash, driver_id, role) values (dh, d.id, case when d.id is null then 'client' else 'driver' end) returning * into t;
  elsif d.id is not null and t.driver_id is distinct from d.id then
    update public.vg_support_threads set driver_id = d.id, role = 'driver' where id = t.id;
  end if;
  select count(*) into n from public.vg_support where thread_id = t.id and dir = 'in' and created_at > now() - interval '1 hour';
  if n >= 20 then raise exception 'rate_limited'; end if;
  if p_request is not null then
    select id into req from public.vg_requests q where q.id = p_request
      and (q.dev_hash = dh or (d.id is not null and (q.taken_by = d.id or exists (select 1 from public.vg_responses x where x.request_id = q.id and x.driver_id = d.id))));
  end if;
  insert into public.vg_support(thread_id, dir, body, request_id, via) values (t.id, 'in', body, req, 'app') returning id into mid;
  update public.vg_support_threads set last_at = now(), last_text = left(body, 140), admin_unread = admin_unread + 1 where id = t.id;
  is_test := p_dev like 'cdtest%' or (d.id is not null and vg_private.is_test_driver(d.id));
  if not is_test then
    perform vg_private.tg_notify_admin(jsonb_build_object('type', 'vg_support', 'msg', mid));
  end if;
  return jsonb_build_object('ok', true, 'messages', vg_private.support_thread_json(t.id));
end;
$$;

create or replace function public.vg_support_thread(p_dev text, p_mark_read boolean default false)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare t public.vg_support_threads%rowtype;
begin
  select * into t from public.vg_support_threads where dev_hash = vg_private.client_dev(p_dev);
  if not found then return jsonb_build_object('messages', '[]'::jsonb, 'unread', 0); end if;
  if coalesce(p_mark_read, false) then
    update public.vg_support set read_at = now() where thread_id = t.id and dir = 'out' and read_at is null;
  end if;
  return jsonb_build_object('messages', vg_private.support_thread_json(t.id),
    'unread', (select count(*) from public.vg_support where thread_id = t.id and dir = 'out' and read_at is null));
end;
$$;

create or replace function public.vg_support_poll(p_dev text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare t public.vg_support_threads%rowtype; m public.vg_support%rowtype; n int;
begin
  select * into t from public.vg_support_threads where dev_hash = vg_private.client_dev(p_dev);
  if not found then return jsonb_build_object('unread', 0); end if;
  select count(*) into n from public.vg_support where thread_id = t.id and dir = 'out' and read_at is null;
  select * into m from public.vg_support where thread_id = t.id and dir = 'out' and read_at is null order by created_at desc limit 1;
  return jsonb_build_object('unread', n, 'last', case when m.id is null then null else jsonb_build_object('id', m.id, 'body', left(m.body, 200), 'at', m.created_at) end);
end;
$$;

-- ответ админа (панель или Telegram)
create or replace function vg_private.support_reply(p_thread uuid, p_body text, p_via text)
returns uuid language plpgsql security definer set search_path = pg_catalog, public, vg_private as $$
declare t public.vg_support_threads%rowtype; mid uuid; body text;
begin
  select * into t from public.vg_support_threads where id = p_thread;
  if not found then raise exception 'no_thread'; end if;
  body := left(trim(coalesce(p_body, '')), 2000);
  if char_length(body) < 1 then raise exception 'bad_text'; end if;
  insert into public.vg_support(thread_id, dir, body, via) values (t.id, 'out', body, p_via) returning id into mid;
  update public.vg_support_threads set last_at = now(), last_text = left(body, 140), admin_unread = 0 where id = t.id;
  update public.vg_support set read_at = now() where thread_id = t.id and dir = 'in' and read_at is null;
  insert into public.vg_push_jobs(kind, driver_id, payload)
  values ('support_reply', t.driver_id, jsonb_build_object('thread', t.id, 'msg', mid, 'dev_hash', t.dev_hash, 'body', left(body, 300)));
  perform vg_private.admin_log('support_reply', 'support', t.id::text, null, jsonb_build_object('via', p_via), left(body, 200));
  return mid;
end;
$$;

create or replace function public.vg_admin_support_list(p_session text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
declare r jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'role', t.role, 'last_at', t.last_at, 'last_text', t.last_text, 'unread', t.admin_unread,
      'driver', (select jsonb_build_object('id', d.id, 'phone', d.phone, 'plate', d.plate, 'name', d.name, 'city', d.city) from public.vg_drivers d where d.id = t.driver_id),
      'client_phone', (select q.phone from public.vg_requests q where q.dev_hash = t.dev_hash order by q.created_at desc limit 1),
      'client_city', (select q.city from public.vg_requests q where q.dev_hash = t.dev_hash order by q.created_at desc limit 1)
    ) order by (t.admin_unread > 0) desc, t.last_at desc), '[]'::jsonb)
    into r from (select * from public.vg_support_threads order by last_at desc limit 100) t;
  return r;
end;
$$;

create or replace function public.vg_admin_support_thread(p_session text, p_thread uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
begin
  perform vg_private.require_admin_session(p_session);
  update public.vg_support set read_at = now() where thread_id = p_thread and dir = 'in' and read_at is null;
  update public.vg_support_threads set admin_unread = 0 where id = p_thread;
  return jsonb_build_object('messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'dir', m.dir, 'body', m.body, 'at', m.created_at,
      'request_id', m.request_id, 'via', m.via) order by m.created_at), '[]'::jsonb)
      from (select * from public.vg_support where thread_id = p_thread order by created_at desc limit 100) m));
end;
$$;

create or replace function public.vg_admin_support_reply(p_session text, p_thread uuid, p_body text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, extensions, public, vg_private as $$
begin
  perform vg_private.require_admin_session(p_session);
  perform vg_private.support_reply(p_thread, p_body, 'panel');
  return public.vg_admin_support_thread(p_session, p_thread);
end;
$$;

-- Telegram: админ ответил reply-ем на уведомление
create or replace function public.vg_internal_support_reply_tg(p_chat bigint, p_reply_to bigint, p_text text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, vg_private as $$
declare m public.vg_support%rowtype; mid uuid;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  if public.vz_tg_admin_chat() is distinct from p_chat then return null; end if;
  select * into m from public.vg_support where tg_msg_id = p_reply_to and dir = 'in' order by created_at desc limit 1;
  if not found then return null; end if;
  mid := vg_private.support_reply(m.thread_id, p_text, 'telegram');
  return jsonb_build_object('ok', true, 'thread', m.thread_id, 'msg', mid);
end;
$$;

-- получатели push и Telegram для задач поддержки / профиля / исправления
create or replace function public.vg_internal_subs_for_support(p_job_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare j public.vg_push_jobs%rowtype; dh text; subs jsonb;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  select * into j from public.vg_push_jobs where id = p_job_id;
  if not found then return '[]'::jsonb; end if;
  dh := j.payload->>'dev_hash';
  select coalesce(jsonb_agg(distinct jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
    into subs from public.vg_push_subs s
   where (j.driver_id is not null and s.driver_id = j.driver_id) or (dh is not null and s.dev_hash = dh);
  return subs;
end;
$$;

create or replace function public.vg_internal_support_tg_target(p_job_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare j public.vg_push_jobs%rowtype; dh text; chats bigint[] := '{}'; c bigint; txt text; com text;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  select * into j from public.vg_push_jobs where id = p_job_id;
  if not found then return null; end if;
  dh := j.payload->>'dev_hash';
  if j.driver_id is not null then
    select tg_chat_id into c from public.vg_drivers where id = j.driver_id and tg_chat_id is not null and coalesce(tg_notify, false);
    if c is not null then chats := chats || c; end if;
  end if;
  if dh is not null then
    select chat_id into c from public.vg_client_tg where dev_hash = dh and notify;
    if c is not null and not (c = any(chats)) then chats := chats || c; end if;
  end if;
  com := coalesce(j.payload->>'comment', j.payload->>'reason', j.payload->>'body', '');
  com := replace(replace(replace(com, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
  txt := case j.kind
    when 'support_reply' then E'💬 <b>Ответ поддержки ВЕЗУ — груз</b>\n\n' || com
    when 'profile_ok' then E'✅ <b>Изменения в профиле одобрены</b>' || case when com <> '' then E'\n' || com else '' end
    when 'profile_no' then E'❌ <b>Изменения в профиле отклонены</b>' || case when com <> '' then E'\n' || com else '' end
    when 'fix_request' then E'✏️ <b>Администратор просит исправить профиль</b>\n' || com
    else null end;
  if txt is null or coalesce(array_length(chats, 1), 0) = 0 then return jsonb_build_object('chats', '[]'::jsonb); end if;
  return jsonb_build_object('chats', to_jsonb(chats), 'text', txt, 'kind', j.kind);
end;
$$;

-- ---------- права ----------
revoke all on function public.vg_profile_get(text) from public;
revoke all on function public.vg_profile_seen(text, uuid) from public;
revoke all on function public.vg_profile_change_submit(text, jsonb) from public;
revoke all on function public.vg_admin_profile_change_decide(text, uuid, text, text, jsonb) from public;
revoke all on function public.vg_internal_profile_change_decide(uuid, text, text) from public, anon, authenticated;
revoke all on function public.vg_admin_profile_changes(text, text) from public;
revoke all on function public.vg_admin_drivers_full(text) from public;
revoke all on function public.vg_admin_requests_full(text, integer) from public;
revoke all on function public.vg_admin_driver_update(text, uuid, jsonb) from public;
revoke all on function public.vg_admin_request_update(text, uuid, jsonb) from public;
revoke all on function public.vg_admin_request_action(text, uuid, text, jsonb) from public;
revoke all on function public.vg_admin_response_update(text, uuid, jsonb) from public;
revoke all on function public.vg_admin_consents(text, integer) from public;
revoke all on function public.vg_admin_log_list(text, integer) from public;
revoke all on function public.vg_support_send(text, text, text, uuid) from public;
revoke all on function public.vg_support_thread(text, boolean) from public;
revoke all on function public.vg_support_poll(text) from public;
revoke all on function public.vg_admin_support_list(text) from public;
revoke all on function public.vg_admin_support_thread(text, uuid) from public;
revoke all on function public.vg_admin_support_reply(text, uuid, text) from public;
revoke all on function public.vg_internal_support_reply_tg(bigint, bigint, text) from public, anon, authenticated;
revoke all on function public.vg_internal_subs_for_support(uuid) from public, anon, authenticated;
revoke all on function public.vg_internal_support_tg_target(uuid) from public, anon, authenticated;
revoke all on function vg_private.request_fix(uuid, text) from public, anon, authenticated;
revoke all on function vg_private.profile_change_decide(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function vg_private.support_reply(uuid, text, text) from public, anon, authenticated;
revoke all on function vg_private.tg_notify_admin(jsonb) from public, anon, authenticated;
revoke all on function vg_private.admin_log(text, text, text, jsonb, jsonb, text) from public, anon, authenticated;

grant execute on function public.vg_profile_get(text) to anon, authenticated;
grant execute on function public.vg_profile_seen(text, uuid) to anon, authenticated;
grant execute on function public.vg_profile_change_submit(text, jsonb) to anon, authenticated;
grant execute on function public.vg_admin_profile_change_decide(text, uuid, text, text, jsonb) to anon, authenticated;
grant execute on function public.vg_admin_profile_changes(text, text) to anon, authenticated;
grant execute on function public.vg_admin_drivers_full(text) to anon, authenticated;
grant execute on function public.vg_admin_requests_full(text, integer) to anon, authenticated;
grant execute on function public.vg_admin_driver_update(text, uuid, jsonb) to anon, authenticated;
grant execute on function public.vg_admin_request_update(text, uuid, jsonb) to anon, authenticated;
grant execute on function public.vg_admin_request_action(text, uuid, text, jsonb) to anon, authenticated;
grant execute on function public.vg_admin_response_update(text, uuid, jsonb) to anon, authenticated;
grant execute on function public.vg_admin_consents(text, integer) to anon, authenticated;
grant execute on function public.vg_admin_log_list(text, integer) to anon, authenticated;
grant execute on function public.vg_support_send(text, text, text, uuid) to anon, authenticated;
grant execute on function public.vg_support_thread(text, boolean) to anon, authenticated;
grant execute on function public.vg_support_poll(text) to anon, authenticated;
grant execute on function public.vg_admin_support_list(text) to anon, authenticated;
grant execute on function public.vg_admin_support_thread(text, uuid) to anon, authenticated;
grant execute on function public.vg_admin_support_reply(text, uuid, text) to anon, authenticated;
grant execute on function public.vg_internal_profile_change_decide(uuid, text, text) to service_role;
grant execute on function public.vg_internal_support_reply_tg(bigint, bigint, text) to service_role;
grant execute on function public.vg_internal_subs_for_support(uuid) to service_role;
grant execute on function public.vg_internal_support_tg_target(uuid) to service_role;
