-- ВЕЗУ — груз: в карточку водителя (vg_me и др.) добавлены имя, автомобиль и признак блокировки.
-- Исходная версия — с подпиской (paid_until); добавлена только строка с name/car/blocked.
create or replace function vg_private.driver_card_json(d public.vg_drivers)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare rate jsonb;
declare p public.vg_driver_pending%rowtype;
begin
  rate := vg_private.driver_rating(d.id);
  select * into p from public.vg_driver_pending where driver_id = d.id;
  return jsonb_build_object(
    'id', d.id, 'phone', d.phone, 'plate', d.plate,
    'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path,
    'mod_status', d.mod_status, 'mod_reason', d.mod_reason, 'mod_at', d.mod_at,
    'paid_until', d.paid_until,
    'rating_avg', rate->>'avg', 'rating_n', coalesce((rate->>'n')::int, 0),
    'pending_review', p.driver_id is not null,
    'pending', case when p.driver_id is null then null else jsonb_build_object(
      'phone', p.phone, 'plate', p.plate, 'tonnage_kg', p.tonnage_kg,
      'city', p.city, 'photo_path', p.photo_path, 'submitted_at', p.submitted_at
    ) end
  ) || jsonb_build_object('name', d.name, 'car', d.car, 'blocked', d.blocked);
end;
$$;
