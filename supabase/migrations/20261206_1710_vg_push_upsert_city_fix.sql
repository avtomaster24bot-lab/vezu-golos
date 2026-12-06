-- Исправление: vg_push_upsert падал с «column reference "city" is ambiguous», когда передан ключ водителя (p_key).
-- Из-за этого push-подписка водителя не привязывалась к карточке. Меняется только имя локальной переменной.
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
  drv_city text;
  city_v text;
  rec public.vg_push_subs%rowtype;
begin
  if p_endpoint is null or char_length(p_endpoint) < 20 or char_length(p_endpoint) > 800 then raise exception 'bad_endpoint'; end if;
  if p_p256dh is null or char_length(p_p256dh) < 20 or char_length(p_p256dh) > 200 then raise exception 'bad_key'; end if;
  if p_auth is null or char_length(p_auth) < 8 or char_length(p_auth) > 200 then raise exception 'bad_key'; end if;
  dh := null;
  if p_dev is not null and p_dev ~ '^[A-Za-z0-9_-]{16,80}$' then dh := vg_private.sha(p_dev); end if;
  drv := null;
  if p_key is not null and length(p_key) >= 16 then
    select d.id, d.city into drv, drv_city from public.vg_drivers d where d.key_hash = vg_private.sha(p_key);
  end if;
  if dh is null and drv is null then raise exception 'bad_dev'; end if;
  city_v := left(trim(coalesce(p_city, drv_city, '')), 40);
  insert into public.vg_push_subs (endpoint, p256dh, auth, dev_hash, driver_id, city)
  values (p_endpoint, p_p256dh, p_auth, dh, drv, nullif(city_v, ''))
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
