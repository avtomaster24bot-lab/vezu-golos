-- ВЕЗУ Голос: ответы водителей клиенту в Telegram (@vezu_orders_bot). Без кабинета:
-- чат привязывается к устройству клиента (dev_hash) и работает для всех его будущих заявок до /stop.
-- Только добавления: новые таблицы и RPC.

create table if not exists public.vg_client_tg (
  dev_hash text primary key,
  chat_id bigint not null,
  notify boolean not null default true,
  linked_at timestamptz not null default now()
);
create index if not exists vg_client_tg_chat on public.vg_client_tg (chat_id);
alter table public.vg_client_tg enable row level security;
revoke all on table public.vg_client_tg from public, anon, authenticated;

create table if not exists public.vg_client_tg_links (
  token_hash text primary key,
  dev_hash text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists vg_client_tg_links_dev on public.vg_client_tg_links (dev_hash, created_at);
alter table public.vg_client_tg_links enable row level security;
revoke all on table public.vg_client_tg_links from public, anon, authenticated;

create table if not exists public.vg_client_tg_sends (
  id bigserial primary key,
  dedupe text not null unique,
  dev_hash text not null,
  request_id uuid,
  kind text not null,
  created_at timestamptz not null default now(),
  result text
);
create index if not exists vg_client_tg_sends_dev_time on public.vg_client_tg_sends (dev_hash, created_at);
alter table public.vg_client_tg_sends enable row level security;
revoke all on table public.vg_client_tg_sends from public, anon, authenticated;
revoke all on sequence public.vg_client_tg_sends_id_seq from public, anon, authenticated;

create or replace function vg_private.client_dev(p_dev text)
returns text language plpgsql immutable
set search_path = pg_catalog, extensions, vg_private
as $$
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  return vg_private.sha(p_dev);
end;
$$;

create or replace function public.vg_tgc_link_start(p_dev text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare dh text; tok text; n int; c public.vg_client_tg%rowtype;
begin
  dh := vg_private.client_dev(p_dev);
  select count(*) into n from public.vg_client_tg_links where dev_hash = dh and created_at > now() - interval '1 hour';
  if n >= 40 then raise exception 'rate_limited'; end if;
  tok := encode(extensions.gen_random_bytes(16), 'hex');
  insert into public.vg_client_tg_links (token_hash, dev_hash, expires_at)
  values (vg_private.sha(tok), dh, now() + interval '30 minutes');
  select * into c from public.vg_client_tg where dev_hash = dh;
  return jsonb_build_object('url', 'https://t.me/vezu_orders_bot?start=vgc_' || tok,
    'linked', c.dev_hash is not null, 'notify', coalesce(c.notify, false));
end;
$$;

create or replace function public.vg_tgc_status(p_dev text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare c public.vg_client_tg%rowtype;
begin
  select * into c from public.vg_client_tg where dev_hash = vg_private.client_dev(p_dev);
  return jsonb_build_object('linked', c.dev_hash is not null, 'notify', coalesce(c.notify, false));
end;
$$;

create or replace function public.vg_tgc_set(p_dev text, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare dh text; n int;
begin
  dh := vg_private.client_dev(p_dev);
  update public.vg_client_tg set notify = coalesce(p_on, false) where dev_hash = dh;
  get diagnostics n = row_count;
  if n = 0 and coalesce(p_on, false) then raise exception 'not_linked'; end if;
  return jsonb_build_object('linked', n > 0, 'notify', n > 0 and coalesce(p_on, false));
end;
$$;

create or replace function public.vg_internal_tgc_bind(p_token text, p_chat bigint)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare l public.vg_client_tg_links%rowtype; active int;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  if p_token is null or p_token !~ '^[a-f0-9]{32}$' or p_chat is null then return null; end if;
  select * into l from public.vg_client_tg_links
   where token_hash = vg_private.sha(p_token) and used_at is null and expires_at > now()
   for update;
  if not found then return null; end if;
  update public.vg_client_tg_links set used_at = now() where token_hash = l.token_hash;
  insert into public.vg_client_tg (dev_hash, chat_id, notify, linked_at)
  values (l.dev_hash, p_chat, true, now())
  on conflict (dev_hash) do update set chat_id = excluded.chat_id, notify = true, linked_at = now();
  select count(*) into active from public.vg_requests
   where dev_hash = l.dev_hash and status in ('open', 'taken', 'delivered') and created_at > now() - interval '24 hours';
  return jsonb_build_object('ok', true, 'active', active);
end;
$$;

create or replace function public.vg_internal_tgc_toggle(p_chat bigint, p_on boolean)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare n int;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  update public.vg_client_tg set notify = coalesce(p_on, false) where chat_id = p_chat;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- Кому из клиентов и что отправить по событию заявки (ответ водителя, принятие, доставка, отмена водителем).
-- Дедупликация: new_offer — по id отклика + updated_at, остальное — по заявке и событию. Лимит 60 в час на устройство.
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
  if not found or j.request_id is null or j.kind not in ('new_offer', 'taken', 'delivered', 'reopened') then return null; end if;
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
      'phone', case when j.kind in ('taken', 'delivered') then d.phone else null end) end,
    'request', jsonb_build_object('id', r.id, 'city', r.city, 'tonnage_kg', r.tonnage_kg, 'cargo', r.cargo,
      'price_tenge', r.price_tenge, 'from_addr', r.from_addr, 'to_addr', r.to_addr, 'route_km', r.route_km,
      'cancel_reason', r.cancel_reason));
end;
$$;

create or replace function public.vg_internal_tgc_result(p_send_id bigint, p_result text, p_unbind boolean default false)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare dh text;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  update public.vg_client_tg_sends set result = left(coalesce(p_result, ''), 120) where id = p_send_id returning dev_hash into dh;
  if coalesce(p_unbind, false) and dh is not null then
    update public.vg_client_tg set notify = false where dev_hash = dh;
  end if;
end;
$$;

revoke all on function vg_private.client_dev(text) from public, anon, authenticated;
revoke all on function public.vg_tgc_link_start(text) from public;
revoke all on function public.vg_tgc_status(text) from public;
revoke all on function public.vg_tgc_set(text, boolean) from public;
grant execute on function public.vg_tgc_link_start(text) to anon, authenticated;
grant execute on function public.vg_tgc_status(text) to anon, authenticated;
grant execute on function public.vg_tgc_set(text, boolean) to anon, authenticated;
revoke all on function public.vg_internal_tgc_bind(text, bigint) from public, anon, authenticated;
revoke all on function public.vg_internal_tgc_toggle(bigint, boolean) from public, anon, authenticated;
revoke all on function public.vg_internal_tgc_target(uuid) from public, anon, authenticated;
revoke all on function public.vg_internal_tgc_result(bigint, text, boolean) from public, anon, authenticated;
grant execute on function public.vg_internal_tgc_bind(text, bigint) to service_role;
grant execute on function public.vg_internal_tgc_toggle(bigint, boolean) to service_role;
grant execute on function public.vg_internal_tgc_target(uuid) to service_role;
grant execute on function public.vg_internal_tgc_result(bigint, text, boolean) to service_role;
