-- ВЕЗУ — груз: нормализованный diff заявок на правку профиля (Было → Стало).
-- Алиасы полей (full_name/car_model и т.п.) сводятся к name/car.
-- Админке отдаём готовый список отличий; саму заявку не меняем и не решаем.

create or replace function vg_private.profile_fields_norm(p jsonb)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, public
as $$
declare f jsonb := '{}'::jsonb; k text; canon text;
declare aliases jsonb := '{
  "full_name":"name","driver_name":"name","fio":"name",
  "car_model":"car","car_name":"car","auto":"car","vehicle":"car","car_brand":"car",
  "gosnomer":"plate","reg_number":"plate",
  "tonnage":"tonnage_kg","tons":"tonnage_kg",
  "photo":"photo_path","photo_url":"photo_path"
}'::jsonb;
begin
  if p is null then return '{}'::jsonb; end if;
  for k in select jsonb_object_keys(p) loop
    canon := coalesce(aliases->>k, k);
    f := f || jsonb_build_object(canon, p->k);
  end loop;
  return f;
end;
$$;

create or replace function vg_private.profile_diff(p_cur jsonb, p_new jsonb)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, public, vg_private
as $$
declare f jsonb := vg_private.profile_fields_norm(p_new);
declare cur jsonb := vg_private.profile_fields_norm(p_cur);
declare keys text[] := array['name','car','phone','plate','tonnage_kg','city','photo_path'];
declare k text; extra text[];
declare labels jsonb := '{"name":"Имя","car":"Автомобиль","phone":"Телефон","plate":"Госномер","tonnage_kg":"Тоннаж","city":"Город","photo_path":"Фото"}'::jsonb;
declare out jsonb := '[]'::jsonb;
declare a text; b text;
begin
  select coalesce(array_agg(x), array[]::text[]) into extra
    from (select jsonb_object_keys(f) as x except select unnest(keys)) s;
  foreach k in array (keys || extra) loop
    if not (f ? k) then continue; end if;
    a := cur->>k; b := f->>k;
    if coalesce(a, '') is not distinct from coalesce(b, '') then continue; end if;
    out := out || jsonb_build_array(jsonb_build_object(
      'key', k,
      'label', coalesce(labels->>k, k),
      'from', cur->k,
      'to', f->k,
      'kind', case when k = 'photo_path' then 'photo' else 'text' end
    ));
  end loop;
  return out;
end;
$$;

revoke all on function vg_private.profile_fields_norm(jsonb) from public, anon, authenticated;
revoke all on function vg_private.profile_diff(jsonb, jsonb) from public, anon, authenticated;

create or replace function public.vg_admin_profile_changes(p_session text, p_status text default 'pending')
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'status', c.status, 'fields', c.fields, 'created_at', c.created_at, 'decided_at', c.decided_at,
      'admin_comment', c.admin_comment, 'fix_id', c.fix_id,
      'driver', jsonb_build_object('id', d.id, 'name', d.name, 'car', d.car, 'phone', d.phone, 'plate', d.plate,
        'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path),
      'diff', vg_private.profile_diff(
        jsonb_build_object('name', d.name, 'car', d.car, 'phone', d.phone, 'plate', d.plate,
          'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path),
        c.fields)
    ) order by c.created_at desc), '[]'::jsonb)
    into r
    from (select * from public.vg_profile_changes where (p_status is null or status = p_status) order by created_at desc limit 100) c
    join public.vg_drivers d on d.id = c.driver_id;
  return r;
end;
$$;

-- pending_change на карточке водителя, чтобы правки были видны не только на вкладке «Изменения».
create or replace function public.vg_admin_drivers_full(p_session text)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select coalesce(jsonb_agg(((to_jsonb(d) - 'key_hash' - 'tg_chat_id' - 'tg_dev_hash') || jsonb_build_object(
      'tg_bound', d.tg_chat_id is not null and coalesce(d.tg_notify, false),
      'subs', (select count(*) from public.vg_push_subs s where s.driver_id = d.id),
      'rating', vg_private.driver_rating(d.id),
      'pending', (select to_jsonb(p) - 'driver_id' from public.vg_driver_pending p where p.driver_id = d.id),
      'fix', (select jsonb_build_object('id', f.id, 'comment', f.comment, 'at', f.created_at) from public.vg_fix_requests f where f.driver_id = d.id and f.status = 'open' order by f.created_at desc limit 1),
      'change_id', (select c.id from public.vg_profile_changes c where c.driver_id = d.id and c.status = 'pending' limit 1),
      'pending_change', (
        select jsonb_build_object(
          'id', c.id, 'fields', c.fields, 'created_at', c.created_at,
          'diff', vg_private.profile_diff(
            jsonb_build_object('name', d.name, 'car', d.car, 'phone', d.phone, 'plate', d.plate,
              'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path),
            c.fields)
        )
        from public.vg_profile_changes c
        where c.driver_id = d.id and c.status = 'pending'
        order by c.created_at desc limit 1
      )
    )) order by d.created_at desc), '[]'::jsonb)
    into r
    from public.vg_drivers d;
  return r;
end;
$$;
