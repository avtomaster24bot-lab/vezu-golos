-- Подписка водителя: дата оплаты. Пока всем ставится год вперёд, проверка срока отключена на клиенте (ENFORCE_SUBSCRIPTION=false).
-- Оплату не списываем. Удалений нет: только добавление колонки и её заполнение.

alter table public.vg_drivers
  add column if not exists paid_until timestamptz;

update public.vg_drivers
   set paid_until = now() + interval '1 year'
 where paid_until is null;

alter table public.vg_drivers
  alter column paid_until set default (now() + interval '1 year');

alter table public.vg_drivers
  alter column paid_until set not null;

create or replace function vg_private.driver_card_json(d public.vg_drivers)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare rate jsonb;
declare p public.vg_driver_pending%rowtype;
begin
  rate := vg_private.driver_rating(d.id);
  select * into p from public.vg_driver_pending where driver_id = d.id;
  return jsonb_build_object(
    'id', d.id, 'phone', d.phone, 'plate', d.plate,
    'tonnage_kg', d.tonnage_kg, 'city', d.city, 'photo_path', d.photo_path,
    'mod_status', d.mod_status, 'mod_reason', d.mod_reason, 'mod_at', d.mod_at,
    'paid_until', d.paid_until,
    'rating_avg', rate->>'avg', 'rating_n', coalesce((rate->>'n')::int, 0),
    'pending_review', p.driver_id is not null,
    'pending', case when p.driver_id is null then null else jsonb_build_object(
      'phone', p.phone, 'plate', p.plate, 'tonnage_kg', p.tonnage_kg,
      'city', p.city, 'photo_path', p.photo_path, 'submitted_at', p.submitted_at
    ) end
  );
end;
$$;

create or replace function public.vg_admin_set_paid_until(
  p_session text,
  p_driver uuid,
  p_paid_until timestamptz default null,
  p_add text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
declare until_ts timestamptz;
begin
  perform vg_private.require_admin_session(p_session);
  if p_driver is null then raise exception 'no_driver'; end if;
  select * into d from public.vg_drivers where id = p_driver;
  if not found then raise exception 'no_driver'; end if;

  if p_add is not null then
    if p_add not in ('month', 'year') then raise exception 'bad_add'; end if;
    until_ts := coalesce(d.paid_until, now());
    if until_ts < now() then until_ts := now(); end if;
    until_ts := until_ts + case p_add
      when 'month' then interval '1 month'
      else interval '1 year'
    end;
  else
    until_ts := p_paid_until;
  end if;

  if until_ts is null then raise exception 'need_date'; end if;
  if until_ts < timestamptz '2020-01-01+05' or until_ts > timestamptz '2045-12-31+05' then
    raise exception 'bad_date';
  end if;

  update public.vg_drivers
     set paid_until = until_ts,
         updated_at = now()
   where id = d.id
   returning * into d;

  return vg_private.driver_card_json(d);
end;
$$;

revoke all on function public.vg_admin_set_paid_until(text, uuid, timestamptz, text) from public;
grant execute on function public.vg_admin_set_paid_until(text, uuid, timestamptz, text) to anon, authenticated;
