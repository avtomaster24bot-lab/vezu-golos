-- Заявки тестового города «Тестополь-ВЕЗУ»: уведомления заказчику в Telegram не отправляются,
-- а только журналируются (vg_client_tg_sends.result = 'simulated'), чтобы E2E мог проверить вид и адресата.
create or replace function public.vg_internal_tgc_target(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare j public.vg_push_jobs%rowtype; r public.vg_requests%rowtype; c public.vg_client_tg%rowtype;
        o public.vg_responses%rowtype; d public.vg_drivers%rowtype; key text; n int; got bigint;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  select * into j from public.vg_push_jobs where id = p_job_id;
  if not found or j.request_id is null or j.kind not in ('new_offer', 'taken', 'delivered', 'reopened', 'confirm_remind', 'expired') then return null; end if;
  select * into r from public.vg_requests where id = j.request_id;
  if not found or r.dev_hash is null then return null; end if;
  select * into c from public.vg_client_tg where dev_hash = r.dev_hash and notify;
  if not found then return null; end if;
  if j.driver_id is not null then select * into d from public.vg_drivers where id = j.driver_id; end if;
  if j.kind = 'new_offer' then
    if r.status <> 'open' then return null; end if;
    select * into o from public.vg_responses
     where request_id = r.id and driver_id = j.driver_id and status = 'pending'
     order by updated_at desc limit 1;
    if not found then return null; end if;
    key := 'offer:' || o.id || ':' || extract(epoch from o.updated_at)::text;
  elsif j.kind = 'taken' then
    key := 'taken:' || r.id || ':' || coalesce(r.taken_by::text, '');
  elsif j.kind = 'delivered' then
    key := 'delivered:' || r.id;
  elsif j.kind = 'confirm_remind' then
    if r.status <> 'delivered' then return null; end if;
    key := 'confirm_remind:' || r.id;
  elsif j.kind = 'expired' then
    if r.status <> 'expired' then return null; end if;
    key := 'expired:' || r.id;
  else
    key := 'reopened:' || r.id || ':' || j.id;
  end if;
  select count(*) into n from public.vg_client_tg_sends where dev_hash = r.dev_hash and created_at > now() - interval '1 hour';
  if n >= 60 then return null; end if;
  insert into public.vg_client_tg_sends (dedupe, dev_hash, request_id, kind)
  values (key, r.dev_hash, r.id, j.kind)
  on conflict (dedupe) do nothing
  returning id into got;
  if got is null then return null; end if;
  if r.city = 'Тестополь-ВЕЗУ' then
    update public.vg_client_tg_sends set result = 'simulated' where id = got;
    return null;
  end if;
  return jsonb_build_object(
    'send_id', got, 'chat_id', c.chat_id, 'kind', j.kind,
    'price', coalesce(o.price_tenge, r.agreed_price, (j.payload->>'price_tenge')::int),
    'driver', case when d.id is null then null else jsonb_build_object(
      'plate', d.plate, 'tonnage_kg', d.tonnage_kg,
      'phone', case when j.kind in ('taken', 'delivered', 'confirm_remind') then d.phone else null end) end,
    'request', jsonb_build_object('id', r.id, 'city', r.city, 'tonnage_kg', r.tonnage_kg, 'cargo', r.cargo,
      'price_tenge', r.price_tenge, 'from_addr', r.from_addr, 'to_addr', r.to_addr, 'route_km', r.route_km,
      'cancel_reason', r.cancel_reason, 'done_note', r.done_note));
end;
$$;
revoke all on function public.vg_internal_tgc_target(uuid) from public, anon, authenticated;
grant execute on function public.vg_internal_tgc_target(uuid) to service_role;
