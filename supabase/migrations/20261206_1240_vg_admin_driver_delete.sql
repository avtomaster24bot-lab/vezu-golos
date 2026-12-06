-- ВЕЗУ — груз: окончательное удаление карточки водителя админом (не архив).
-- История заявок и откликов сохраняется: ссылка на водителя обнуляется (SET NULL).
-- Фото в storage.vg_photos удаляются. Телефон снова свободен для регистрации.

alter table public.vg_responses
  alter column driver_id drop not null;

alter table public.vg_responses drop constraint if exists vg_responses_driver_id_fkey;
alter table public.vg_responses
  add constraint vg_responses_driver_id_fkey
  foreign key (driver_id) references public.vg_drivers(id) on delete set null;

alter table public.vg_requests drop constraint if exists vg_requests_taken_by_fkey;
alter table public.vg_requests
  add constraint vg_requests_taken_by_fkey
  foreign key (taken_by) references public.vg_drivers(id) on delete set null;

create or replace function public.vg_admin_driver_delete(p_session text, p_driver uuid, p_confirm text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private, storage
as $$
declare d public.vg_drivers%rowtype;
declare conf text;
declare ok_confirm boolean := false;
declare n_photos integer := 0;
declare n_offers integer := 0;
declare n_reopen integer := 0;
begin
  perform vg_private.require_admin_session(p_session);
  if p_driver is null then raise exception 'no_driver'; end if;
  select * into d from public.vg_drivers where id = p_driver for update;
  if not found then raise exception 'no_driver'; end if;

  conf := upper(trim(coalesce(p_confirm, '')));
  if conf = 'УДАЛИТЬ' then ok_confirm := true; end if;
  if d.plate is not null and vg_private.norm_plate(p_confirm) is not distinct from d.plate then ok_confirm := true; end if;
  if not ok_confirm then raise exception 'bad_confirm'; end if;

  update public.vg_responses
     set status = 'withdrawn', updated_at = now()
   where driver_id = d.id and status = 'pending';
  get diagnostics n_offers = row_count;

  update public.vg_requests
     set status = 'open', taken_by = null, agreed_price = null,
         delivered_at = null, cancel_reason = null, cancelled_by = null
   where taken_by = d.id and status in ('taken', 'delivered');
  get diagnostics n_reopen = row_count;

  delete from public.vg_support_threads where driver_id = d.id;
  delete from public.vg_push_subs where driver_id = d.id;
  delete from public.vg_tg_links where driver_id = d.id;
  delete from public.vg_tg_sends where driver_id = d.id;
  delete from public.vg_driver_pending where driver_id = d.id;
  delete from public.vg_profile_changes where driver_id = d.id;
  delete from public.vg_fix_requests where driver_id = d.id;
  delete from public.vg_admin_fix_wait where driver_id = d.id;
  update public.vg_admin_notices set driver_id = null where driver_id = d.id;

  -- Storage API блокирует прямой DELETE; официальный обход как в storage.delete_lifecycle_objects.
  -- После удаления строки каталога публичный URL отдаёт 404 (PII фото недоступно).
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects
   where bucket_id = 'vg_photos'
     and (name = d.id::text or name like d.id::text || '/%');
  get diagnostics n_photos = row_count;

  -- в журнал: госномер и время, без телефона
  perform vg_private.admin_log(
    'driver_delete',
    'driver',
    d.id::text,
    jsonb_build_object('plate', d.plate, 'city', d.city, 'at', now()),
    jsonb_build_object('photos', n_photos, 'offers_withdrawn', n_offers, 'reopened', n_reopen),
    'Госномер ' || coalesce(d.plate, '—')
  );

  delete from public.vg_drivers where id = d.id;

  return jsonb_build_object('ok', true, 'id', d.id, 'plate', d.plate, 'photos', n_photos, 'offers_withdrawn', n_offers, 'reopened', n_reopen);
end;
$$;

revoke all on function public.vg_admin_driver_delete(text, uuid, text) from public;
grant execute on function public.vg_admin_driver_delete(text, uuid, text) to anon, authenticated;
