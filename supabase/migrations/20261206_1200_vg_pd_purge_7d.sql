-- ID-16: персональные данные заказчика в заявках стираются через 7 дней (разрешено владельцем).
-- Строки заявок НЕ удаляются: остаётся обезличенная статистика (город, тоннаж, груз, цены, статус, даты, км).
-- Стираем: телефон (→ 70000000000), адреса и координаты маршрута, привязку к устройству (dev_hash → 'purged').
-- Технические журналы клиента старше 7 дней (дедуп Telegram, ссылки привязки, черновики калькулятора) удаляются.
-- Водители, согласия (доказательство согласия), am_*, vz_* — не трогаем.

alter table public.vg_requests add column if not exists pd_purged_at timestamptz;

create or replace function vg_private.purge_client_pd(p_days integer default 7)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
declare n_req int := 0; n_send int := 0; n_link int := 0; n_draft int := 0; res jsonb;
declare cutoff timestamptz := now() - make_interval(days => greatest(coalesce(p_days, 7), 7));
begin
  update public.vg_requests
     set phone = '70000000000',      -- заглушка (столбец NOT NULL, формат 7XXXXXXXXXX)
         from_addr = null, to_addr = null,
         from_lat = null, from_lng = null, to_lat = null, to_lng = null,
         dev_hash = 'purged',            -- заглушка: устройство больше не связано с заявкой
         pd_purged_at = now()
   where created_at < cutoff
     and status not in ('open', 'taken', 'delivered')
     and pd_purged_at is null;
  get diagnostics n_req = row_count;

  delete from public.vg_client_tg_sends where created_at < cutoff;
  get diagnostics n_send = row_count;
  delete from public.vg_client_tg_links where created_at < cutoff and (used_at is not null or expires_at < now());
  get diagnostics n_link = row_count;
  delete from public.vg_calc_drafts where created_at < cutoff;
  get diagnostics n_draft = row_count;

  res := jsonb_build_object('requests', n_req, 'client_tg_sends', n_send, 'client_tg_links', n_link,
                            'calc_drafts', n_draft, 'days', greatest(coalesce(p_days, 7), 7));
  insert into public.vg_admin_log(action, target_type, target_id, before, after, note)
  values ('pd_purge', 'system', 'vg_requests', null, res, 'auto: client PD older than 7 days');
  return res;
end;
$$;
revoke all on function vg_private.purge_client_pd(integer) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'vg-pd-purge') then
    perform cron.unschedule('vg-pd-purge');
  end if;
  -- 21:40 UTC = 02:40 Алматы
  perform cron.schedule('vg-pd-purge', '40 21 * * *', 'select vg_private.purge_client_pd(7);');
end $$;
