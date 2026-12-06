-- Водитель сам отменил работу: его принятое предложение помечается withdrawn (а не declined),
-- иначе ему приходило «Клиент отказался» (push/всплывашка), хотя отменил он сам.
create or replace function public.vg_cancel_job(p_dev text, p_key text, p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare r public.vg_requests%rowtype;
declare d public.vg_drivers%rowtype;
declare reason text;
declare is_client boolean := false;
declare is_driver boolean := false;
begin
  perform vg_private.settle_delivered();
  select * into r from public.vg_requests where id = p_id;
  if not found then raise exception 'no_request'; end if;
  if p_dev is not null and p_dev ~ '^[A-Za-z0-9_-]{16,80}$' and r.dev_hash = vg_private.sha(p_dev) then
    is_client := true;
  end if;
  if p_key is not null and length(p_key) >= 16 then
    select * into d from public.vg_drivers where key_hash = vg_private.sha(p_key);
    if found and r.taken_by is not null and r.taken_by = d.id then is_driver := true; end if;
  end if;
  if not is_client and not is_driver then raise exception 'forbidden'; end if;

  if r.status = 'open' then
    if not is_client then raise exception 'forbidden'; end if;
    update public.vg_requests set status = 'cancelled', cancelled_by = 'client',
           cancel_reason = nullif(left(trim(coalesce(p_reason, '')), 200), '')
     where id = r.id and status = 'open';
    update public.vg_responses set status = 'declined' where request_id = r.id and status = 'pending';
    return jsonb_build_object('id', r.id, 'status', 'cancelled', 'by', 'client');
  end if;

  if r.status not in ('taken', 'delivered') then raise exception 'already'; end if;
  reason := left(trim(coalesce(p_reason, '')), 200);
  if char_length(reason) < 2 then raise exception 'need_reason'; end if;

  if is_driver then
    update public.vg_requests
       set status = 'open', taken_by = null, agreed_price = null,
           delivered_at = null, cancelled_by = 'driver', cancel_reason = reason
     where id = r.id and status in ('taken', 'delivered');
    update public.vg_responses set status = 'withdrawn'
     where request_id = r.id and driver_id = d.id and status = 'accepted';
    insert into public.vg_push_jobs (kind, request_id, driver_id, payload)
    values ('reopened', r.id, d.id, jsonb_build_object('reason', reason));
    return jsonb_build_object('id', r.id, 'status', 'open', 'by', 'driver', 'cancel_reason', reason);
  end if;

  update public.vg_requests
     set status = 'cancelled', cancelled_by = 'client', cancel_reason = reason
   where id = r.id and status in ('taken', 'delivered');
  return jsonb_build_object('id', r.id, 'status', 'cancelled', 'by', 'client', 'cancel_reason', reason);
end;
$$;

