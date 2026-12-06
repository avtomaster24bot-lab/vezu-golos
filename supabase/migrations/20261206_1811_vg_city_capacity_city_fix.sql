-- Исправление: в vg_city_capacity имя переменной city конфликтовало с колонкой d.city.
create or replace function public.vg_city_capacity(p_city text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  city_v text;
  items jsonb;
  n int;
  max_kg int;
begin
  city_v := left(trim(coalesce(p_city, '')), 40);
  if char_length(city_v) < 2 then raise exception 'bad_city'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('kg', t.kg, 'n', t.n) order by t.kg), '[]'::jsonb),
         coalesce(sum(t.n), 0)::int,
         max(t.kg)
    into items, n, max_kg
    from (
      select d.tonnage_kg as kg, count(*)::int as n
        from public.vg_drivers d
       where d.city = city_v
         and d.mod_status = 'approved'
         and d.photo_path is not null
         and not coalesce(d.blocked, false)
         and d.paid_until is not null
         and d.paid_until > now()
       group by d.tonnage_kg
    ) t;
  return jsonb_build_object(
    'city', city_v,
    'items', items,
    'drivers', n,
    'max_kg', max_kg
  );
end;
$$;

revoke all on function public.vg_city_capacity(text) from public;
grant execute on function public.vg_city_capacity(text) to anon, authenticated;

