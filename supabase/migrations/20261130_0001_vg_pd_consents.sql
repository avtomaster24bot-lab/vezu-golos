-- ВЕЗУ — груз: журнал согласий на обработку персональных данных (pd_v1).
-- Только добавления: новая таблица vg_consents, RPC и мягкая запись при регистрации/заявке.
-- Не трогает am_*, vz_* и не удаляет пользовательские данные.

create table if not exists public.vg_consents (
  dev_hash text not null,
  version text not null,
  accepted_at timestamptz not null default now(),
  user_agent text,
  source text not null default 'explicit',
  primary key (dev_hash, version)
);
create index if not exists vg_consents_accepted on public.vg_consents (accepted_at desc);
alter table public.vg_consents enable row level security;
revoke all on table public.vg_consents from public, anon, authenticated;

create or replace function vg_private.note_pd_consent(
  p_hash text, p_version text, p_source text, p_ua text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then return; end if;
  if p_version is null or char_length(p_version) < 3 or char_length(p_version) > 32 then return; end if;
  insert into public.vg_consents (dev_hash, version, accepted_at, user_agent, source)
  values (
    p_hash,
    p_version,
    now(),
    nullif(left(trim(coalesce(p_ua, '')), 240), ''),
    left(coalesce(nullif(trim(p_source), ''), 'implied'), 40)
  )
  on conflict (dev_hash, version) do nothing;
end;
$$;
revoke all on function vg_private.note_pd_consent(text, text, text, text) from public, anon, authenticated;

create or replace function vg_private.trg_pd_consent()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, vg_private
as $$
begin
  if TG_TABLE_NAME = 'vg_requests' then
    perform vg_private.note_pd_consent(NEW.dev_hash, 'pd_v1', 'implied_on_create_request', null);
  elsif TG_TABLE_NAME = 'vg_drivers' then
    perform vg_private.note_pd_consent(NEW.key_hash, 'pd_v1', 'implied_on_register', null);
  end if;
  return NEW;
end;
$$;
revoke all on function vg_private.trg_pd_consent() from public, anon, authenticated;

drop trigger if exists vg_requests_pd_consent on public.vg_requests;
create trigger vg_requests_pd_consent
  after insert on public.vg_requests
  for each row execute function vg_private.trg_pd_consent();

drop trigger if exists vg_drivers_pd_consent on public.vg_drivers;
create trigger vg_drivers_pd_consent
  after insert or update on public.vg_drivers
  for each row execute function vg_private.trg_pd_consent();

create or replace function public.vg_record_consent(p_dev text, p_version text, p_ua text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare
  h text;
  ver text;
  ua text;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  ver := left(trim(coalesce(p_version, '')), 32);
  if ver is distinct from 'pd_v1' then raise exception 'bad_version'; end if;
  ua := nullif(left(trim(coalesce(p_ua, '')), 240), '');
  h := vg_private.sha(p_dev);
  insert into public.vg_consents (dev_hash, version, accepted_at, user_agent, source)
  values (h, ver, now(), ua, 'explicit')
  on conflict (dev_hash, version) do update
    set accepted_at = now(),
        user_agent = excluded.user_agent,
        source = 'explicit';
  return jsonb_build_object('ok', true, 'version', ver, 'accepted_at', now());
end;
$$;

create or replace function public.vg_consent_status(p_dev text, p_version text default 'pd_v1')
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions, public, vg_private
as $$
declare c public.vg_consents%rowtype;
begin
  if p_dev is null or p_dev !~ '^[A-Za-z0-9_-]{16,80}$' then raise exception 'bad_dev'; end if;
  if p_version is null or p_version !~ '^[A-Za-z0-9._-]{3,32}$' then raise exception 'bad_version'; end if;
  select * into c from public.vg_consents
   where dev_hash = vg_private.sha(p_dev) and version = p_version;
  if not found then
    return jsonb_build_object('ok', false, 'version', p_version);
  end if;
  return jsonb_build_object(
    'ok', true, 'version', c.version, 'accepted_at', c.accepted_at, 'source', c.source
  );
end;
$$;

revoke all on function public.vg_record_consent(text, text, text) from public;
revoke all on function public.vg_consent_status(text, text) from public;
grant execute on function public.vg_record_consent(text, text, text) to anon, authenticated;
grant execute on function public.vg_consent_status(text, text) to anon, authenticated;
