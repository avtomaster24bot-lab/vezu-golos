-- ВЕЗУ — груз: «Сколько стоит» — приблизительная стоимость доставки по калькулятору, прикреплённая к заявке.
-- Только добавления: 2 столбца, новая таблица-черновик, триггер BEFORE INSERT и 2 новые RPC.
-- Существующие функции (vg_create_request, vg_driver_feed, route_json …) не меняются.

alter table public.vg_requests
  add column if not exists calc_price integer,
  add column if not exists calc_km numeric(7,1);

alter table public.vg_requests drop constraint if exists vg_requests_calc_chk;
alter table public.vg_requests add constraint vg_requests_calc_chk check (
  (calc_price is null or calc_price between 500 and 99999999)
  and (calc_km is null or calc_km between 0 and 5000)
);

-- Черновик: клиент отправляет расчёт прямо перед созданием заявки, триггер переносит его в заявку (атомарно с INSERT).
create table if not exists public.vg_calc_drafts (
  dev_hash text primary key,
  tonnage_kg integer not null,
  city text not null,
  calc_price integer not null check (calc_price between 500 and 99999999),
  calc_km numeric(7,1) check (calc_km is null or calc_km between 0 and 5000),
  created_at timestamptz not null default now()
);
alter table public.vg_calc_drafts enable row level security;
revoke all on table public.vg_calc_drafts from public, anon, authenticated;

create or replace function public.vg_calc_draft(p_dev text, p_tonnage integer, p_city text, p_price integer, p_km numeric)
returns void
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare dh text; c text;
begin
  dh := vg_private.client_dev(p_dev);
  if p_price is null then delete from public.vg_calc_drafts where dev_hash = dh; return; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  c := left(trim(coalesce(p_city, '')), 40);
  if char_length(c) < 2 then raise exception 'bad_city'; end if;
  if p_price < 500 or p_price > 99999999 then raise exception 'bad_price'; end if;
  if p_km is not null and (p_km < 0 or p_km > 5000) then raise exception 'bad_km'; end if;
  insert into public.vg_calc_drafts (dev_hash, tonnage_kg, city, calc_price, calc_km, created_at)
  values (dh, p_tonnage, c, p_price, round(p_km, 1), now())
  on conflict (dev_hash) do update
    set tonnage_kg = excluded.tonnage_kg, city = excluded.city, calc_price = excluded.calc_price,
        calc_km = excluded.calc_km, created_at = now();
end;
$$;
revoke all on function public.vg_calc_draft(text, integer, text, integer, numeric) from public;
grant execute on function public.vg_calc_draft(text, integer, text, integer, numeric) to anon, authenticated;

create or replace function vg_private.calc_apply()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare dr public.vg_calc_drafts%rowtype;
begin
  if NEW.dev_hash is null then return NEW; end if;
  select * into dr from public.vg_calc_drafts where dev_hash = NEW.dev_hash;
  if found then
    delete from public.vg_calc_drafts where dev_hash = NEW.dev_hash;
    if NEW.calc_price is null and dr.created_at > now() - interval '15 minutes'
       and dr.tonnage_kg = NEW.tonnage_kg and dr.city = NEW.city then
      NEW.calc_price := dr.calc_price;
      NEW.calc_km := dr.calc_km;
    end if;
  end if;
  return NEW;
end;
$$;
revoke all on function vg_private.calc_apply() from public, anon, authenticated;
drop trigger if exists vg_requests_calc_apply on public.vg_requests;
create trigger vg_requests_calc_apply before insert on public.vg_requests
  for each row execute function vg_private.calc_apply();

-- Ориентир по калькулятору для заявок: водителю (те же условия видимости, что у vg_request_routes) или клиенту (по dev).
create or replace function public.vg_request_calc(p_key text, p_dev text, p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype; out jsonb;
begin
  if p_ids is null or cardinality(p_ids) = 0 then return '{}'::jsonb; end if;
  if cardinality(p_ids) > 60 then raise exception 'too_many'; end if;
  if p_key is not null then
    select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
    if not found then raise exception 'no_driver'; end if;
    select coalesce(jsonb_object_agg(r.id::text, jsonb_build_object('price', r.calc_price, 'km', r.calc_km)), '{}'::jsonb) into out
      from public.vg_requests r
     where r.id = any(p_ids) and r.calc_price is not null
       and (r.taken_by = d.id
            or (r.status = 'open' and r.city = d.city and r.tonnage_kg <= d.tonnage_kg
                and r.created_at > now() - interval '24 hours'));
    return out;
  end if;
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  select coalesce(jsonb_object_agg(r.id::text, jsonb_build_object('price', r.calc_price, 'km', r.calc_km)), '{}'::jsonb) into out
    from public.vg_requests r
   where r.id = any(p_ids) and r.calc_price is not null and r.dev_hash = vg_private.sha(p_dev);
  return out;
end;
$$;
revoke all on function public.vg_request_calc(text, text, uuid[]) from public;
grant execute on function public.vg_request_calc(text, text, uuid[]) to anon, authenticated;
