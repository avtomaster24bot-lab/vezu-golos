-- Активная заявка живёт при смене роли и перезапуске; отмена; web push.

do $$
declare c name;
begin
  select conname into c
    from pg_constraint
   where conrelid = 'public.vg_requests'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) ~ 'status'
     and pg_get_constraintdef(oid) ~ 'open';
  if c is not null then
    execute format('alter table public.vg_requests drop constraint %I', c);
  end if;
end $$;

alter table public.vg_requests
  add constraint vg_requests_status_check
  check (status in ('open', 'taken', 'cancelled'));

create table if not exists public.vg_push_subs (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  dev_hash text,
  driver_id uuid references public.vg_drivers(id) on delete set null,
  city text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists vg_push_subs_dev on public.vg_push_subs (dev_hash);
create index if not exists vg_push_subs_drv on public.vg_push_subs (driver_id);
create index if not exists vg_push_subs_city on public.vg_push_subs (city);

create table if not exists public.vg_push_jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('new_request','new_offer','taken','agreed','declined','cancelled')),
  request_id uuid references public.vg_requests(id) on delete cascade,
  driver_id uuid references public.vg_drivers(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  result jsonb
);
create index if not exists vg_push_jobs_unsent on public.vg_push_jobs (created_at) where sent_at is null;

alter table public.vg_push_subs enable row level security;
alter table public.vg_push_jobs enable row level security;
revoke all on table public.vg_push_subs from public, anon, authenticated;
revoke all on table public.vg_push_jobs from public, anon, authenticated;

create or replace function public.vg_cancel_request(p_dev text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  select * into r from public.vg_requests
   where id = p_id and dev_hash = vg_private.sha(p_dev) and status = 'open'
     and created_at > now() - interval '24 hours';
  if not found then raise exception 'no_request'; end if;
  update public.vg_requests set status = 'cancelled' where id = r.id;
  update public.vg_responses set status = 'declined' where request_id = r.id and status = 'pending';
  return jsonb_build_object('id', r.id, 'status', 'cancelled');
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
  select id into rid from public.vg_requests
   where dev_hash = vg_private.sha(p_dev)
     and created_at > now() - interval '24 hours'
     and status in ('open', 'taken')
   order by case when status = 'open' then 0 else 1 end, created_at desc
   limit 1;
  if rid is null then return null; end if;
  return public.vg_request_get(p_dev, rid);
end;
$$;

create or replace function public.vg_push_upsert(
  p_dev text, p_key text, p_endpoint text, p_p256dh text, p_auth text, p_city text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  dh text;
  drv uuid;
  city text;
  rec public.vg_push_subs%rowtype;
begin
  if p_endpoint is null or char_length(p_endpoint) < 20 or char_length(p_endpoint) > 800 then raise exception 'bad_endpoint'; end if;
  if p_p256dh is null or char_length(p_p256dh) < 20 or char_length(p_p256dh) > 200 then raise exception 'bad_key'; end if;
  if p_auth is null or char_length(p_auth) < 8 or char_length(p_auth) > 200 then raise exception 'bad_key'; end if;
  dh := null;
  if p_dev is not null and p_dev ~ '^[A-Za-z0-9_-]{16,80}$' then dh := vg_private.sha(p_dev); end if;
  drv := null;
  if p_key is not null and length(p_key) >= 16 then
    select id, city into drv, city from public.vg_drivers where key_hash = vg_private.sha(p_key);
  end if;
  if dh is null and drv is null then raise exception 'bad_dev'; end if;
  city := left(trim(coalesce(p_city, city, '')), 40);
  insert into public.vg_push_subs (endpoint, p256dh, auth, dev_hash, driver_id, city)
  values (p_endpoint, p_p256dh, p_auth, dh, drv, nullif(city, ''))
  on conflict (endpoint) do update
    set p256dh = excluded.p256dh,
        auth = excluded.auth,
        dev_hash = coalesce(excluded.dev_hash, public.vg_push_subs.dev_hash),
        driver_id = coalesce(excluded.driver_id, public.vg_push_subs.driver_id),
        city = coalesce(excluded.city, public.vg_push_subs.city),
        updated_at = now()
  returning * into rec;
  return jsonb_build_object('id', rec.id, 'ok', true);
end;
$$;

create or replace function public.vg_push_delete(p_dev text, p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare dh text;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  dh := vg_private.sha(p_dev);
  delete from public.vg_push_subs where endpoint = p_endpoint and dev_hash = dh;
  return jsonb_build_object('ok', true);
end;
$$;

-- Вызывается только service_role из edge-функции. Секрет не отдаём anon.
create or replace function public.vg_internal_get_vapid()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, vault, public
as $$
declare priv text; hook text;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  select decrypted_secret into priv from vault.decrypted_secrets where name = 'vg_vapid_private' limit 1;
  select decrypted_secret into hook from vault.decrypted_secrets where name = 'vg_push_hook' limit 1;
  return jsonb_build_object('private', priv, 'hook', hook);
end;
$$;

create or replace function public.vg_internal_claim_jobs(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare jobs jsonb;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  with cte as (
    select id from public.vg_push_jobs
     where sent_at is null
     order by created_at
     limit greatest(1, least(coalesce(p_limit, 20), 50))
     for update skip locked
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', j.id, 'kind', j.kind, 'request_id', j.request_id, 'driver_id', j.driver_id,
      'payload', j.payload, 'created_at', j.created_at,
      'request', case when r.id is null then null else jsonb_build_object(
        'id', r.id, 'city', r.city, 'tonnage_kg', r.tonnage_kg, 'cargo', r.cargo,
        'price_tenge', r.price_tenge, 'status', r.status, 'dev_hash', r.dev_hash,
        'agreed_price', r.agreed_price
      ) end
    ) order by j.created_at), '[]'::jsonb)
    into jobs
    from cte
    join public.vg_push_jobs j on j.id = cte.id
    left join public.vg_requests r on r.id = j.request_id;
  return jobs;
end;
$$;

create or replace function public.vg_internal_mark_job(p_id uuid, p_result jsonb)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden';
  end if;
  update public.vg_push_jobs set sent_at = now(), result = p_result where id = p_id;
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
  if j.kind in ('new_offer', 'taken') then
    select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
      into subs from public.vg_push_subs s where r.id is not null and s.dev_hash = r.dev_hash;
  elsif j.kind in ('agreed', 'declined', 'cancelled') then
    if j.kind = 'cancelled' then
      select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
        into subs
        from public.vg_push_subs s
        where s.driver_id in (select driver_id from public.vg_responses where request_id = j.request_id);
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
  elsif TG_OP = 'UPDATE' and NEW.status = 'cancelled' and OLD.status is distinct from 'cancelled' then
    insert into public.vg_push_jobs (kind, request_id, payload) values ('cancelled', NEW.id, '{}'::jsonb);
  end if;
  return NEW;
end;
$$;

create or replace function vg_private.on_response_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if NEW.status = 'pending' and (TG_OP = 'INSERT' or OLD.status is distinct from 'pending') then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('new_offer', NEW.request_id, NEW.driver_id, jsonb_build_object('price_tenge', NEW.price_tenge));
  elsif TG_OP = 'UPDATE' and NEW.status = 'accepted' and OLD.status = 'pending' then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('agreed', NEW.request_id, NEW.driver_id, jsonb_build_object('price_tenge', NEW.price_tenge));
  elsif NEW.status = 'declined' and (TG_OP = 'INSERT' or (TG_OP = 'UPDATE' and OLD.status is distinct from 'declined')) then
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('declined', NEW.request_id, NEW.driver_id, jsonb_build_object('price_tenge', NEW.price_tenge, 'request_status', (select status from public.vg_requests where id = NEW.request_id)));
  end if;
  return NEW;
end;
$$;

drop trigger if exists vg_requests_push on public.vg_requests;
create trigger vg_requests_push after insert or update of status on public.vg_requests
  for each row execute function vg_private.on_request_change();

drop trigger if exists vg_responses_push on public.vg_responses;
create trigger vg_responses_push after insert or update of status on public.vg_responses
  for each row execute function vg_private.on_response_change();

create or replace function vg_private.fire_push()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, vault, net, public
as $$
declare hook text;
begin
  select decrypted_secret into hook from vault.decrypted_secrets where name = 'vg_push_hook' limit 1;
  if hook is null or length(hook) < 8 then return NEW; end if;
  perform net.http_post(
    url := 'https://sfgrwquitlnzlkyzashb.supabase.co/functions/v1/vg-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-vg-hook', hook),
    body := jsonb_build_object('drain', true)
  );
  return NEW;
end;
$$;

drop trigger if exists vg_push_jobs_fire on public.vg_push_jobs;
create trigger vg_push_jobs_fire after insert on public.vg_push_jobs
  for each row execute function vg_private.fire_push();

revoke all on function public.vg_cancel_request(text, uuid) from public;
revoke all on function public.vg_client_active(text) from public;
revoke all on function public.vg_push_upsert(text, text, text, text, text, text) from public;
revoke all on function public.vg_push_delete(text, text) from public;
revoke all on function public.vg_internal_get_vapid() from public, anon, authenticated;
revoke all on function public.vg_internal_claim_jobs(integer) from public, anon, authenticated;
revoke all on function public.vg_internal_mark_job(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.vg_internal_subs_for_job(uuid) from public, anon, authenticated;

grant execute on function public.vg_cancel_request(text, uuid) to anon, authenticated;
grant execute on function public.vg_client_active(text) to anon, authenticated;
grant execute on function public.vg_push_upsert(text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.vg_push_delete(text, text) to anon, authenticated;
grant execute on function public.vg_internal_get_vapid() to service_role;
grant execute on function public.vg_internal_claim_jobs(integer) to service_role;
grant execute on function public.vg_internal_mark_job(uuid, jsonb) to service_role;
grant execute on function public.vg_internal_subs_for_job(uuid) to service_role;
