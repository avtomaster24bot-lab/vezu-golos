-- v52 admin: честно показать, уйдёт ли ответ поддержки в Telegram / push.
-- Сама доставка не меняется: в Telegram пишем только если чат привязан.

create or replace function vg_private.support_channels(p_thread uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare t public.vg_support_threads%rowtype;
declare has_tg boolean := false;
declare has_push boolean := false;
begin
  select * into t from public.vg_support_threads where id = p_thread;
  if not found then
    return jsonb_build_object('app', true, 'telegram', false, 'push', false);
  end if;
  if t.driver_id is not null then
    select exists(
      select 1 from public.vg_drivers d
       where d.id = t.driver_id and d.tg_chat_id is not null and coalesce(d.tg_notify, false)
    ) into has_tg;
    select exists(select 1 from public.vg_push_subs s where s.driver_id = t.driver_id) into has_push;
  end if;
  if t.dev_hash is not null then
    if not has_tg then
      select exists(select 1 from public.vg_client_tg c where c.dev_hash = t.dev_hash and coalesce(c.notify, false)) into has_tg;
    end if;
    if not has_push then
      select exists(select 1 from public.vg_push_subs s where s.dev_hash = t.dev_hash) into has_push;
    end if;
  end if;
  return jsonb_build_object('app', true, 'telegram', has_tg, 'push', has_push);
end;
$$;

create or replace function public.vg_admin_support_list(p_session text)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'extensions', 'public', 'vg_private'
as $$
declare r jsonb;
begin
  perform vg_private.require_admin_session(p_session);
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'role', t.role, 'last_at', t.last_at, 'last_text', t.last_text, 'unread', t.admin_unread,
      'driver', (select jsonb_build_object('id', d.id, 'phone', d.phone, 'plate', d.plate, 'name', d.name, 'city', d.city) from public.vg_drivers d where d.id = t.driver_id),
      'client_phone', (select q.phone from public.vg_requests q where q.dev_hash = t.dev_hash order by q.created_at desc limit 1),
      'client_city', (select q.city from public.vg_requests q where q.dev_hash = t.dev_hash order by q.created_at desc limit 1),
      'telegram', coalesce((ch.ch->>'telegram')::boolean, false),
      'push', coalesce((ch.ch->>'push')::boolean, false)
    ) order by (t.admin_unread > 0) desc, t.last_at desc), '[]'::jsonb)
    into r
    from (select * from public.vg_support_threads order by last_at desc limit 100) t
    cross join lateral (select vg_private.support_channels(t.id) as ch) ch;
  return r;
end;
$$;

create or replace function public.vg_admin_support_thread(p_session text, p_thread uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'extensions', 'public', 'vg_private'
as $$
begin
  perform vg_private.require_admin_session(p_session);
  update public.vg_support set read_at = now() where thread_id = p_thread and dir = 'in' and read_at is null;
  update public.vg_support_threads set admin_unread = 0 where id = p_thread;
  return jsonb_build_object(
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'dir', m.dir, 'body', m.body, 'at', m.created_at,
        'request_id', m.request_id, 'via', m.via) order by m.created_at), '[]'::jsonb)
        from (select * from public.vg_support where thread_id = p_thread order by created_at desc limit 100) m),
    'delivery', vg_private.support_channels(p_thread)
  );
end;
$$;

revoke all on function public.vg_admin_support_list(text) from public;
revoke all on function public.vg_admin_support_thread(text, uuid) from public;
grant execute on function public.vg_admin_support_list(text) to anon, authenticated;
grant execute on function public.vg_admin_support_thread(text, uuid) to anon, authenticated;
