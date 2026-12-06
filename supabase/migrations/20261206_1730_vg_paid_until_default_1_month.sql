-- Новые регистрации: первый месяц без оплаты (paid_until = now() + 1 month).
-- Существующие строки не меняем — только DEFAULT колонки. vg_register_driver не задаёт paid_until явно, берёт DEFAULT.
alter table public.vg_drivers
  alter column paid_until set default (now() + interval '1 month');
