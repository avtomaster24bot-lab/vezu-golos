-- Когда водитель получил заявку в работу, его ожидающие предложения по другим заявкам снимаются (withdrawn),
-- чтобы заказчики не видели предложение занятого водителя и не получали ошибку «busy» при согласии.
create or replace function vg_private.match_request(p_request uuid, p_driver uuid, p_price integer)
returns public.vg_requests
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare r public.vg_requests%rowtype;
declare d public.vg_drivers%rowtype;
begin
  perform vg_private.settle_delivered();
  select * into d from public.vg_drivers where id = p_driver;
  if not found or d.mod_status is distinct from 'approved' or d.photo_path is null then
    raise exception 'not_approved';
  end if;
  if vg_private.driver_busy(p_driver, p_request) then raise exception 'busy'; end if;
  update public.vg_requests
     set status = 'taken', taken_by = p_driver, agreed_price = p_price
   where id = p_request
     and status = 'open'
     and created_at > now() - interval '24 hours'
  returning * into r;
  if not found then raise exception 'already'; end if;
  update public.vg_responses
     set status = 'declined'
   where request_id = p_request and driver_id <> p_driver and status = 'pending';
  update public.vg_responses
     set status = 'withdrawn'
   where driver_id = p_driver and request_id <> p_request and status = 'pending';
  return r;
end;
$$;
