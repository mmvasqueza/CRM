-- T015 — scheduled jobs (pg_cron): alert retries every 2 minutes (AC22, AC29), a daily keep-alive
-- so the free Supabase project is not paused (decision #12), and a daily purge of old rate-limit
-- rows (intake_rate grows with every new source) and old pg_cron run records.
--
-- No secret lives in this file. The jobs read what they need from Supabase Vault at run time:
--   crm_app_url                  e.g. https://<project>.vercel.app
--   crm_alerts_dispatch_secret   the same value as ALERTS_DISPATCH_SECRET in the app
--   crm_supabase_url             e.g. https://<ref>.supabase.co
--   crm_supabase_publishable_key the project's publishable key (sb_publishable_…)
-- Without them (local, CI, a fresh project) the jobs do nothing, so a test stack never calls out.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- One CRM setting from Vault by its exact name, or null. Only `crm_*` names can be read, so this
-- helper can never become a reader for other Vault secrets.
create function public.crm_secret(p_name text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.decrypted_secret
    from vault.decrypted_secrets s
   where p_name like 'crm\_%'
     and s.name = p_name
   limit 1;
$$;

comment on function public.crm_secret(text) is
  'Reads one crm_* setting from Vault for the scheduled jobs. Not callable by API roles.';

-- A base URL the jobs may call, without its trailing slash, or null. HTTPS only (a bearer secret
-- must never travel in clear text), except for local addresses used in development.
create function public.crm_base_url(p_url text)
returns text
language sql
immutable
set search_path = ''
as $$
  select rtrim(p_url, '/')
   where p_url ~ '^https://[^/?#@\s]+(/[^?#\s]*)?$'
      or p_url ~ '^http://(localhost|127\.0\.0\.1|host\.docker\.internal)(:[0-9]+)?(/[^?#\s]*)?$';
$$;

comment on function public.crm_base_url(text) is
  'https URL (or a local http one) without its trailing slash; anything else gives null.';

-- Asks the app to send due alerts. Returns the pg_net request id, or null when not configured.
create function public.cron_dispatch_alerts()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url    text := public.crm_base_url(public.crm_secret('crm_app_url'));
  v_secret text := public.crm_secret('crm_alerts_dispatch_secret');
begin
  if v_url is null or v_secret is null then
    return null;
  end if;
  return net.http_post(
    url                  := v_url || '/api/alerts/dispatch',
    body                 := '{}'::jsonb,
    headers              := jsonb_build_object(
                              'Authorization', 'Bearer ' || v_secret,
                              'Content-Type', 'application/json'),
    timeout_milliseconds := 10000
  );
end;
$$;

comment on function public.cron_dispatch_alerts() is
  'pg_cron, every 2 min: POST /api/alerts/dispatch with the dispatch secret (alert retries).';

-- The keep-alive target: a query the publishable key may run that touches no data. A plain table
-- read would be refused for the anon role before any query runs (round-2 review), so the
-- keep-alive calls this instead and gets a real 200 from a query Postgres executed.
create function public.keep_alive()
returns boolean
language sql
stable
set search_path = ''
as $$
  select true;
$$;

comment on function public.keep_alive() is
  'Answers true. Called once a day through the API so the free plan sees the project as active.';

revoke all on function public.keep_alive() from public, authenticated, service_role;
grant execute on function public.keep_alive() to anon;

-- One real database query a day through the project API, so the free plan counts the project as
-- active and does not pause it (decision #12).
create function public.cron_keep_alive()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text := public.crm_base_url(public.crm_secret('crm_supabase_url'));
  v_key text := public.crm_secret('crm_supabase_publishable_key');
begin
  if v_url is null or v_key is null then
    return null;
  end if;
  return net.http_post(
    url                  := v_url || '/rest/v1/rpc/keep_alive',
    body                 := '{}'::jsonb,
    headers              := jsonb_build_object('apikey', v_key, 'Content-Type', 'application/json'),
    timeout_milliseconds := 10000
  );
end;
$$;

comment on function public.cron_keep_alive() is
  'pg_cron, daily: one REST query to the project so the free plan does not pause it.';

-- Rate-limit windows last 10 minutes: rows older than a day can go. pg_cron's own run records
-- (about 720 a day from the retry job) are kept for 7 days. Returns the rate-limit rows deleted.
create function public.purge_intake_rate()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  delete from public.intake_rate where window_start < now() - interval '1 day';
  get diagnostics v_rows = row_count;
  delete from cron.job_run_details where end_time < now() - interval '7 days';
  return v_rows;
end;
$$;

comment on function public.purge_intake_rate() is
  'pg_cron, daily: deletes rate-limit rows older than a day and cron run records older than 7 days.';

revoke all on function public.crm_secret(text) from public, anon, authenticated, service_role;
revoke all on function public.crm_base_url(text) from public, anon, authenticated, service_role;
revoke all on function public.cron_dispatch_alerts() from public, anon, authenticated, service_role;
revoke all on function public.cron_keep_alive() from public, anon, authenticated, service_role;
revoke all on function public.purge_intake_rate() from public, anon, authenticated, service_role;

-- cron.schedule with a job name replaces an existing job of that name, so re-applying is safe.
select cron.schedule('crm-alert-retry', '*/2 * * * *', 'select public.cron_dispatch_alerts()');
select cron.schedule('crm-keep-alive', '17 12 * * *', 'select public.cron_keep_alive()');
select cron.schedule('crm-intake-rate-purge', '43 3 * * *', 'select public.purge_intake_rate()');
