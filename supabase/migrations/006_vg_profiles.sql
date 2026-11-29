-- Правка профиля водителя по ключу. Не трогает vz_* и am_*. Клиентский кабинет не создаём.

create or replace function public.vg_me(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  d public.vg_drivers%rowtype;
  rate jsonb;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then return null; end if;
  rate := vg_private.driver_rating(d.id);
  return jsonb_build_object(
    'id', d.id, 'phone', d.phone, 'plate', d.plate,
    'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path,
    'rating_avg', rate->>'avg', 'rating_n', coalesce((rate->>'n')::int, 0)
  );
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
  city text;
  d public.vg_drivers%rowtype;
  rate jsonb;
begin
  h := vg_private.require_key(p_key);
  ph := vg_private.norm_phone(p_phone);
  if ph is null or ph !~ '^77[0-9]{9}$' then raise exception 'bad_phone'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  city := left(trim(coalesce(p_city, '')), 40);
  if char_length(city) < 2 then raise exception 'bad_city'; end if;
  pl := vg_private.norm_plate(p_plate);

  select * into d from public.vg_drivers where key_hash = h;
  if not found then raise exception 'no_driver'; end if;
  if exists (select 1 from public.vg_drivers x where x.phone = ph and x.id <> d.id) then
    raise exception 'phone_taken';
  end if;

  update public.vg_drivers
     set phone = ph, plate = pl, tonnage_kg = p_tonnage, city = city, updated_at = now()
   where id = d.id
   returning * into d;

  rate := vg_private.driver_rating(d.id);
  return jsonb_build_object(
    'id', d.id, 'phone', d.phone, 'plate', d.plate,
    'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path,
    'rating_avg', rate->>'avg', 'rating_n', coalesce((rate->>'n')::int, 0)
  );
end;
$$;

-- Та же проверка мобильного KZ (+7 7XX…) при регистрации; обновление идёт по ключу, без второй карточки.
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
  rate jsonb;
begin
  h := vg_private.require_key(p_key);
  ph := vg_private.norm_phone(p_phone);
  if ph is null or ph !~ '^77[0-9]{9}$' then raise exception 'bad_phone'; end if;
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

  rate := vg_private.driver_rating(d.id);
  return jsonb_build_object(
    'id', d.id, 'phone', d.phone, 'plate', d.plate,
    'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path,
    'rating_avg', rate->>'avg', 'rating_n', coalesce((rate->>'n')::int, 0)
  );
end;
$$;

revoke all on function public.vg_update_driver(text, text, text, integer, text) from public;
grant execute on function public.vg_update_driver(text, text, text, integer, text) to anon, authenticated;
grant execute on function public.vg_me(text) to anon, authenticated;
grant execute on function public.vg_register_driver(text, text, text, integer, text, text) to anon, authenticated;
