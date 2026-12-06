-- Водитель с незакрытой работой (taken/delivered) не может отправлять новые предложения: сервер проверяет, а не только интерфейс.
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
  if vg_private.driver_busy(d.id) then raise exception 'busy'; end if;
  if p_price is not null and (p_price < 500 or p_price > 99999999) then raise exception 'bad_price'; end if;

  select * into r from public.vg_requests
   where id = p_id and status = 'open'
     and city = d.city and tonnage_kg <= d.tonnage_kg
     and created_at > now() - interval '24 hours'
   for update;
  if not found then raise exception 'already'; end if;

  if r.price_tenge is null then
    if p_price is null then raise exception 'need_price'; end if;
    accept_at := null;
  elsif p_price is null or p_price = r.price_tenge then
    accept_at := r.price_tenge;
  else
    accept_at := null;
  end if;

  -- прошлое ожидающее предложение этого водителя заменяется новым
  update public.vg_responses
     set status = 'superseded'
   where request_id = r.id and driver_id = d.id and status = 'pending';

  insert into public.vg_responses (request_id, driver_id, price_tenge, status)
  values (r.id, d.id, coalesce(accept_at, p_price), case when accept_at is not null then 'accepted' else 'pending' end)
  returning * into offer;

  if accept_at is not null then
    r := vg_private.match_request(r.id, d.id, accept_at);
    return jsonb_build_object(
      'id', r.id, 'status', 'taken', 'offer_status', 'accepted', 'response_id', offer.id,
      'client_phone', r.phone, 'tonnage_kg', r.tonnage_kg, 'city', r.city,
      'cargo', r.cargo, 'agreed_price', r.agreed_price
    );
  end if;

  return jsonb_build_object(
    'id', r.id, 'status', 'open', 'offer_status', 'pending',
    'price_tenge', offer.price_tenge, 'tonnage_kg', r.tonnage_kg,
    'city', r.city, 'cargo', r.cargo, 'response_id', offer.id,
    'updated_at', offer.updated_at
  );
end;
$$;
