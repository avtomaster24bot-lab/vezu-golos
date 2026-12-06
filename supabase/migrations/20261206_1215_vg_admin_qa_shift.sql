-- Тестовый сдвиг времени для E2E: только с сессией админа и только для заявок «Тестополь-ВЕЗУ».
-- Сдвигает назад created_at / taken_at / delivered_at / confirm_reminded_at / done_at / expired_at заявки на p_minutes.
-- Реальные заявки (любой другой город) не меняются: исключение 'not_test'.
create or replace function public.vg_admin_qa_shift(p_session text, p_request uuid, p_minutes integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype; iv interval;
begin
  perform vg_private.require_admin_session(p_session);
  if p_minutes is null or p_minutes < 1 or p_minutes > 20160 then raise exception 'bad_minutes'; end if;
  select * into r from public.vg_requests where id = p_request for update;
  if not found then raise exception 'no_request'; end if;
  if r.city is distinct from 'Тестополь-ВЕЗУ' then raise exception 'not_test'; end if;
  iv := make_interval(mins => p_minutes);
  update public.vg_requests
     set created_at = created_at - iv,
         taken_at = taken_at - iv,
         delivered_at = delivered_at - iv,
         confirm_reminded_at = confirm_reminded_at - iv,
         done_at = done_at - iv,
         expired_at = expired_at - iv
   where id = p_request;
  perform vg_private.admin_log('qa_shift', 'request', p_request::text, null, jsonb_build_object('minutes', p_minutes), 'QA test city only');
  return jsonb_build_object('ok', true, 'minutes', p_minutes);
end;
$$;
revoke all on function public.vg_admin_qa_shift(text, uuid, integer) from public;
grant execute on function public.vg_admin_qa_shift(text, uuid, integer) to anon, authenticated;

-- QA-запуск ночного стирания по требованию (та же функция, что в cron), только с сессией админа.
create or replace function public.vg_admin_qa_purge(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
begin
  perform vg_private.require_admin_session(p_session);
  return vg_private.purge_client_pd(7);
end;
$$;
revoke all on function public.vg_admin_qa_purge(text) from public;
grant execute on function public.vg_admin_qa_purge(text) to anon, authenticated;
