-- ВЕЗУ Голос: лимит одноразовых ссылок Telegram 40 в час (приложение теперь хранит ссылку 25 минут).
-- Водитель: получить одноразовую ссылку t.me/vezu_orders_bot?start=vgsub_<token> (30 минут).
create or replace function public.vg_tg_link_start(p_key text, p_dev text default null)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare d public.vg_drivers%rowtype; tok text; dh text; n int;
begin
  select * into d from public.vg_drivers where key_hash = vg_private.require_key(p_key);
  if not found then raise exception 'no_driver'; end if;
  if d.photo_path is null then raise exception 'need_photo'; end if;
  select count(*) into n from public.vg_tg_links where driver_id = d.id and created_at > now() - interval '1 hour';
  if n >= 40 then raise exception 'rate_limited'; end if;
  if p_dev is not null and p_dev ~ '^[A-Za-z0-9_-]{16,80}$' then dh := vg_private.sha(p_dev); end if;
  tok := encode(extensions.gen_random_bytes(16), 'hex');
  insert into public.vg_tg_links (token_hash, driver_id, dev_hash, expires_at)
  values (vg_private.sha(tok), d.id, dh, now() + interval '30 minutes');
  if dh is not null then update public.vg_drivers set tg_dev_hash = dh where id = d.id; end if;
  return jsonb_build_object('token', tok, 'url', 'https://t.me/vezu_orders_bot?start=vgsub_' || tok,
    'linked', d.tg_chat_id is not null, 'notify', d.tg_notify);
end;
$$;

