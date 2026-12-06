-- Намерение оплатить: водитель нажал «Месяц»/«Год» (открылся WhatsApp владельцу). Только добавление.
create table if not exists public.vg_pay_intents (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.vg_drivers(id),
  plan text not null check (plan in ('month', 'year')),
  created_at timestamptz not null default now()
);
create index if not exists vg_pay_intents_driver_idx on public.vg_pay_intents (driver_id, created_at desc);
alter table public.vg_pay_intents enable row level security;
revoke all on table public.vg_pay_intents from public, anon, authenticated;

create or replace function public.vg_pay_intent(p_key text, p_plan text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype;
begin
  if p_plan not in ('month', 'year') then raise exception 'bad_plan'; end if;
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  -- не чаще одной записи на плату в минуту (защита от дребезга)
  if not exists (select 1 from public.vg_pay_intents
                  where driver_id = d.id and plan = p_plan and created_at > now() - interval '1 minute') then
    insert into public.vg_pay_intents(driver_id, plan) values (d.id, p_plan);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.vg_admin_pay_intents(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
begin
  perform vg_private.require_admin_session(p_session);
  return coalesce((
    select jsonb_object_agg(x.driver_id::text, jsonb_build_object('plan', x.plan, 'at', x.created_at))
    from (
      select distinct on (driver_id) driver_id, plan, created_at
        from public.vg_pay_intents
       where created_at > now() - interval '14 days'
       order by driver_id, created_at desc
    ) x
  ), '{}'::jsonb);
end;
$$;

revoke all on function public.vg_pay_intent(text, text) from public;
revoke all on function public.vg_admin_pay_intents(text) from public;
grant execute on function public.vg_pay_intent(text, text) to anon, authenticated;
grant execute on function public.vg_admin_pay_intents(text) to anon, authenticated;
