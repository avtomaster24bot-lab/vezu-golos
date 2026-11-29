-- ВЕЗУ Голос: заявки водителю в Telegram (@vezu_orders_bot) + web push без своих заявок.
-- Только добавления: новые nullable-колонки, новая таблица, новые RPC; vg_internal_subs_for_job
-- заменён (create or replace) — та же логика + не слать водителю его собственную заявку.

alter table public.vg_drivers add column if not exists tg_chat_id bigint;
alter table public.vg_drivers add column if not exists tg_notify boolean not null default false;
alter table public.vg_drivers add column if not exists tg_linked_at timestamptz;
alter table public.vg_drivers add column if not exists tg_dev_hash text;

create table if not exists public.vg_tg_links (
  token_hash text primary key,
  driver_id uuid not null references public.vg_drivers(id) on delete cascade,
  dev_hash text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists vg_tg_links_driver on public.vg_tg_links (driver_id, created_at);
alter table public.vg_tg_links enable row level security;
revoke all on table public.vg_tg_links from public, anon, authenticated;

create table if not exists public.vg_tg_sends (
  id bigserial primary key,
  driver_id uuid not null references public.vg_drivers(id) on delete cascade,
  request_id uuid not null references public.vg_requests(id) on delete cascade,
  created_at timestamptz not null default now(),
  result text,
  unique (driver_id, request_id)
);
create index if not exists vg_tg_sends_driver_time on public.vg_tg_sends (driver_id, created_at);
alter table public.vg_tg_sends enable row level security;
revoke all on table public.vg_tg_sends from public, anon, authenticated;
revoke all on sequence public.vg_tg_sends_id_seq from public, anon, authenticated;

-- Водитель: получить одноразовую ссылку t.me/vezu_orders_bot?start=vgsub_<token> (30 минут).
create or replace function public.vg_tg_link_start(p_key text, p_dev text default null)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype; tok text; dh text; n int;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  if d.photo_path is null then raise exception 'need_photo'; end if;
  select count(*) into n from public.vg_tg_links where driver_id = d.id and created_at > now() - interval '1 hour';
  if n >= 12 then raise exception 'rate_limited'; end if;
  if p_dev is not null and p_dev ~ '^[A-Za-z0-9_-]{16,80}$' then dh := vg_private.sha(p_dev); end if;
  tok := encode(extensions.gen_random_bytes(16), 'hex');
  insert into public.vg_tg_links (token_hash, driver_id, dev_hash, expires_at)
  values (vg_private.sha(tok), d.id, dh, now() + interval '30 minutes');
  if dh is not null then update public.vg_drivers set tg_dev_hash = dh where id = d.id; end if;
  return jsonb_build_object('token', tok, 'url', 'https://t.me/vezu_orders_bot?start=vgsub_' || tok,
    'linked', d.tg_chat_id is not null, 'notify', d.tg_notify);
end;
$$;

create or replace function public.vg_tg_status(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  return jsonb_build_object('linked', d.tg_chat_id is not null, 'notify', d.tg_chat_id is not null and d.tg_notify);
end;
$$;

create or replace function public.vg_tg_set(p_key text, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  if coalesce(p_on, false) and d.tg_chat_id is null then raise exception 'not_linked'; end if;
  update public.vg_drivers set tg_notify = coalesce(p_on, false) where id = d.id;
  return jsonb_build_object('linked', d.tg_chat_id is not null, 'notify', d.tg_chat_id is not null and coalesce(p_on, false));
end;
$$;

-- Бот (service_role): привязать чат по токену.
create or replace function public.vg_internal_tg_bind(p_token text, p_chat bigint)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare l public.vg_tg_links%rowtype; d public.vg_drivers%rowtype;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  if p_token is null or p_token !~ '^[a-f0-9]{32}$' or p_chat is null then return null; end if;
  select * into l from public.vg_tg_links
   where token_hash = vg_private.sha(p_token) and used_at is null and expires_at > now()
   for update;
  if not found then return null; end if;
  update public.vg_tg_links set used_at = now() where token_hash = l.token_hash;
  -- один чат = один водитель ВЕЗУ Голос
  update public.vg_drivers set tg_chat_id = null, tg_notify = false where tg_chat_id = p_chat and id <> l.driver_id;
  update public.vg_drivers
     set tg_chat_id = p_chat, tg_notify = true, tg_linked_at = now(),
         tg_dev_hash = coalesce(l.dev_hash, tg_dev_hash)
   where id = l.driver_id
   returning * into d;
  return jsonb_build_object('plate', d.plate, 'city', d.city, 'tonnage_kg', d.tonnage_kg);
end;
$$;

create or replace function public.vg_internal_tg_toggle(p_chat bigint, p_on boolean)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare n int;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  update public.vg_drivers set tg_notify = coalesce(p_on, false) where tg_chat_id = p_chat;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- Кому отправить новую заявку в Telegram. Отмечает отправку (без дублей), лимит 30 в час на водителя.
create or replace function public.vg_internal_tg_targets(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare j public.vg_push_jobs%rowtype; r public.vg_requests%rowtype; chats jsonb;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  select * into j from public.vg_push_jobs where id = p_job_id;
  if not found or j.kind <> 'new_request' or j.request_id is null then return null; end if;
  select * into r from public.vg_requests where id = j.request_id;
  if not found or r.status <> 'open' or r.created_at < now() - interval '2 hours' then return null; end if;
  with cand as (
    select d.id, d.tg_chat_id
      from public.vg_drivers d
     where d.tg_notify and d.tg_chat_id is not null
       and d.city = r.city
       and d.tonnage_kg >= r.tonnage_kg
       and d.photo_path is not null
       and d.mod_status = 'approved'
       and (d.phone is null or r.phone is null or d.phone <> r.phone)
       and (r.dev_hash is null or d.tg_dev_hash is distinct from r.dev_hash)
       and not exists (select 1 from public.vg_push_subs s where s.driver_id = d.id and r.dev_hash is not null and s.dev_hash = r.dev_hash)
       and (select count(*) from public.vg_tg_sends t where t.driver_id = d.id and t.created_at > now() - interval '1 hour') < 30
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

create or replace function public.vg_internal_tg_result(p_driver uuid, p_request uuid, p_result text, p_unbind boolean default false)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  update public.vg_tg_sends set result = left(coalesce(p_result, ''), 120) where driver_id = p_driver and request_id = p_request;
  if coalesce(p_unbind, false) then
    update public.vg_drivers set tg_chat_id = null, tg_notify = false where id = p_driver;
  end if;
end;
$$;

-- Web push о новой заявке: прежние условия + не своему же устройству/телефону.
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
       and r.status = 'open'
       and d.city = r.city
       and d.tonnage_kg >= r.tonnage_kg
       and d.photo_path is not null
       and d.mod_status = 'approved'
       and (r.dev_hash is null or s.dev_hash is distinct from r.dev_hash)
       and (d.phone is null or r.phone is null or d.phone <> r.phone);
  else
    subs := '[]'::jsonb;
  end if;
  return coalesce(subs, '[]'::jsonb);
end;
$$;

revoke all on function public.vg_tg_link_start(text, text) from public;
revoke all on function public.vg_tg_status(text) from public;
revoke all on function public.vg_tg_set(text, boolean) from public;
grant execute on function public.vg_tg_link_start(text, text) to anon, authenticated;
grant execute on function public.vg_tg_status(text) to anon, authenticated;
grant execute on function public.vg_tg_set(text, boolean) to anon, authenticated;
revoke all on function public.vg_internal_tg_bind(text, bigint) from public, anon, authenticated;
revoke all on function public.vg_internal_tg_toggle(bigint, boolean) from public, anon, authenticated;
revoke all on function public.vg_internal_tg_targets(uuid) from public, anon, authenticated;
revoke all on function public.vg_internal_tg_result(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.vg_internal_subs_for_job(uuid) from public, anon, authenticated;
grant execute on function public.vg_internal_tg_bind(text, bigint) to service_role;
grant execute on function public.vg_internal_tg_toggle(bigint, boolean) to service_role;
grant execute on function public.vg_internal_tg_targets(uuid) to service_role;
grant execute on function public.vg_internal_tg_result(uuid, uuid, text, boolean) to service_role;
grant execute on function public.vg_internal_subs_for_job(uuid) to service_role;
