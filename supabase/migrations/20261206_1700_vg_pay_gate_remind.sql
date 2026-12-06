-- Подписка: срок оплаты, напоминания (push + Telegram) и запрет брать заявки после срока. Только добавление.
-- Срок считаем по датам Asia/Almaty: «оплачено до 06.12» — последний день 06.12 включительно.

create or replace function vg_private.pay_days_left(p_until timestamptz)
returns integer language sql stable set search_path = pg_catalog as $$
  select case when p_until is null then null
    else ((p_until at time zone 'Asia/Almaty')::date - (now() at time zone 'Asia/Almaty')::date) end;
$$;

-- журнал напоминаний: не чаще одного на водителя в день. Без FK, чтобы не мешать окончательному удалению карточки.
create table if not exists public.vg_pay_remind_log (
  id bigserial primary key,
  driver_id uuid not null,
  day date not null,
  stage text not null,
  days_left integer not null,
  created_at timestamptz not null default now(),
  unique (driver_id, day)
);
alter table public.vg_pay_remind_log enable row level security;
revoke all on table public.vg_pay_remind_log from public, anon, authenticated;

-- записи о намерении оплатить не должны мешать удалению водителя
alter table public.vg_pay_intents drop constraint if exists vg_pay_intents_driver_id_fkey;
alter table public.vg_pay_intents
  add constraint vg_pay_intents_driver_id_fkey foreign key (driver_id) references public.vg_drivers(id) on delete cascade;

do $$
declare c name; def text; kinds text[]; k text;
begin
  select conname, pg_get_constraintdef(oid) into c, def from pg_constraint
   where conrelid = 'public.vg_push_jobs'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~ 'kind';
  select coalesce(array_agg(m[1]), '{}') into kinds from regexp_matches(coalesce(def, ''), '''([a-z_]+)''::text', 'g') as m;
  if not ('pay_remind' = any(kinds)) then kinds := array_append(kinds, 'pay_remind'::text); end if;
  if c is not null then execute format('alter table public.vg_push_jobs drop constraint %I', c); end if;
  execute 'alter table public.vg_push_jobs add constraint vg_push_jobs_kind_check check (kind in (' ||
    (select string_agg(quote_literal(x), ',') from unnest(kinds) x) || '))';
end $$;

-- ежедневный прогон: за 3, 2, 1 день, в день окончания и каждый день после; блокированных и не одобренных пропускаем
create or replace function vg_private.pay_remind_run(p_now timestamptz default now())
returns integer language plpgsql security definer set search_path = pg_catalog, public, vg_private as $$
declare r record; today date; dl integer; stage text; n integer := 0; got bigint;
begin
  today := (p_now at time zone 'Asia/Almaty')::date;
  for r in
    select id, paid_until from public.vg_drivers
     where coalesce(blocked, false) = false and mod_status = 'approved' and paid_until is not null
  loop
    dl := (r.paid_until at time zone 'Asia/Almaty')::date - today;
    if dl > 3 then continue; end if;
    stage := case when dl < 0 then 'over' else 'd' || dl end;
    insert into public.vg_pay_remind_log(driver_id, day, stage, days_left) values (r.id, today, stage, dl)
      on conflict (driver_id, day) do nothing;
    get diagnostics got = row_count;
    if got = 0 then continue; end if;
    insert into public.vg_push_jobs(kind, driver_id, payload)
      values ('pay_remind', r.id, jsonb_build_object('days', dl, 'stage', stage, 'until', to_char(r.paid_until at time zone 'Asia/Almaty', 'DD.MM.YYYY')));
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function vg_private.pay_remind_run(timestamptz) from public, anon, authenticated;

-- получатели Telegram для напоминаний (тестовый город в Telegram не пишем)
create or replace function public.vg_internal_pay_tg_target(p_job_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, vg_private as $$
declare j public.vg_push_jobs%rowtype; c bigint; dl integer; until_t text; txt text;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'forbidden'; end if;
  select * into j from public.vg_push_jobs where id = p_job_id;
  if not found or j.driver_id is null then return jsonb_build_object('chats', '[]'::jsonb); end if;
  if vg_private.is_test_driver(j.driver_id) then return jsonb_build_object('chats', '[]'::jsonb, 'simulated', true); end if;
  select tg_chat_id into c from public.vg_drivers
   where id = j.driver_id and tg_chat_id is not null and coalesce(tg_notify, false) and coalesce(blocked, false) = false;
  if c is null then return jsonb_build_object('chats', '[]'::jsonb); end if;
  dl := coalesce((j.payload->>'days')::integer, 0);
  until_t := coalesce(j.payload->>'until', '');
  txt := case
    when dl < 0 then E'⛔ <b>Сервис отключён</b>\nОплатите, чтобы брать заявки. Оплачено было до ' || until_t || '.'
    when dl = 0 then E'⏰ <b>Сегодня последний день оплаты сервиса</b>\nОплачено до ' || until_t || '. Продлите, чтобы не потерять возможность брать заявки.'
    else E'⏰ <b>Оплата сервиса заканчивается</b>\nОсталось ' || dl || ' дн. (до ' || until_t || '). Продлите, чтобы брать заявки без перерыва.'
  end;
  return jsonb_build_object('chats', to_jsonb(array[c]), 'text', txt, 'kind', 'pay_remind');
end;
$$;
revoke all on function public.vg_internal_pay_tg_target(uuid) from public, anon, authenticated;
grant execute on function public.vg_internal_pay_tg_target(uuid) to service_role;

-- 05:00 UTC = 10:00 Asia/Almaty
select cron.schedule('vg-pay-remind', '0 5 * * *', 'select vg_private.pay_remind_run();');

create or replace function public.vg_take(p_key text, p_id uuid, p_price integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  d public.vg_drivers%rowtype;
  r public.vg_requests%rowtype;
  accept_at integer;
  offer public.vg_responses%rowtype;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  if d.photo_path is null then raise exception 'need_photo'; end if;
  if d.mod_status is distinct from 'approved' then raise exception 'not_approved'; end if;
  -- срок оплаты закончился: ленту видно, взять/предложить нельзя (проверка на сервере)
  if vg_private.pay_days_left(d.paid_until) < 0 then raise exception 'unpaid'; end if;
  if vg_private.driver_busy(d.id) then raise exception 'busy'; end if;
  if p_price is not null and (p_price < 500 or p_price > 99999999) then raise exception 'bad_price'; end if;

  select * into r from public.vg_requests
   where id = p_id and status = 'open'
     and city = d.city and tonnage_kg <= d.tonnage_kg
     and created_at > now() - interval '24 hours'
   for update;
  if not found then raise exception 'already'; end if;

  if r.price_tenge is null then
    if p_price is null then raise exception 'need_price'; end if;
    accept_at := null;
  elsif p_price is null or p_price = r.price_tenge then
    accept_at := r.price_tenge;
  else
    accept_at := null;
  end if;

  -- прошлое ожидающее предложение этого водителя заменяется новым
  update public.vg_responses
     set status = 'superseded'
   where request_id = r.id and driver_id = d.id and status = 'pending';

  insert into public.vg_responses (request_id, driver_id, price_tenge, status)
  values (r.id, d.id, coalesce(accept_at, p_price), case when accept_at is not null then 'accepted' else 'pending' end)
  returning * into offer;

  if accept_at is not null then
    r := vg_private.match_request(r.id, d.id, accept_at);
    return jsonb_build_object(
      'id', r.id, 'status', 'taken', 'offer_status', 'accepted', 'response_id', offer.id,
      'client_phone', r.phone, 'tonnage_kg', r.tonnage_kg, 'city', r.city,
      'cargo', r.cargo, 'agreed_price', r.agreed_price
    );
  end if;

  return jsonb_build_object(
    'id', r.id, 'status', 'open', 'offer_status', 'pending',
    'price_tenge', offer.price_tenge, 'tonnage_kg', r.tonnage_kg,
    'city', r.city, 'cargo', r.cargo, 'response_id', offer.id,
    'updated_at', offer.updated_at
  );
end;
$$;
