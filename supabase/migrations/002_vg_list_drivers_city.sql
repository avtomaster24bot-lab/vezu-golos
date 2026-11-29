create or replace function public.vg_list_drivers(p_city text, p_tonnage integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare v_city text;
begin
  v_city := left(trim(coalesce(p_city, '')), 40);
  if char_length(v_city) < 2 then raise exception 'bad_city'; end if;
  if p_tonnage not in (500, 1000, 2000, 3000, 5000) then raise exception 'bad_tonnage'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'phone', d.phone, 'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
      'city', d.city, 'photo_path', d.photo_path
    ) order by d.tonnage_kg, d.created_at)
    from public.vg_drivers d
    where d.city = v_city
      and d.tonnage_kg >= p_tonnage
      and d.photo_path is not null
  ), '[]'::jsonb);
end;
$$;
