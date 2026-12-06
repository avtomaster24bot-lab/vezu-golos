-- ВЕЗУ — груз (owner t184u): закрыть прямой доступ к админским таблицам.
-- У остальных vg_* уже включён RLS без политик и нет GRANT для anon/authenticated;
-- доступ только через SECURITY DEFINER RPC и service_role. Здесь то же самое
-- для пяти таблиц, у которых RLS был выключен (права у anon и так отозваны).
-- Политик не добавляем: любая permissive-политика открыла бы чтение.
-- FORCE RLS не включаем: владельцу и service_role нужен доступ из RPC/cron.

alter table public.vg_driver_pending enable row level security;
alter table public.vg_admin_logins enable row level security;
alter table public.vg_admin_sessions enable row level security;
alter table public.vg_admin_fix_wait enable row level security;
alter table public.vg_admin_notices enable row level security;

revoke all on table public.vg_driver_pending from public, anon, authenticated;
revoke all on table public.vg_admin_logins from public, anon, authenticated;
revoke all on table public.vg_admin_sessions from public, anon, authenticated;
revoke all on table public.vg_admin_fix_wait from public, anon, authenticated;
revoke all on table public.vg_admin_notices from public, anon, authenticated;
