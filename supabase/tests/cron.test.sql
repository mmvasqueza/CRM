-- T015 — scheduled jobs (AC22, AC29; decision #12): the three pg_cron rows, their functions, and
-- what each function does. Everything happens inside one transaction that is rolled back, so the
-- requests queued here are never sent (pg_net only sends committed rows).
begin;
create extension if not exists pgtap with schema extensions;

select plan(72);

set local statement_timeout = '15s';

-- The schedules (the done-check) -----------------------------------------------------------------
select results_eq(
  $$select jobname, schedule, command, active from cron.job
     where jobname like 'crm-%' order by jobname$$,
  $$values
      ('crm-alert-retry'::text, '*/2 * * * *'::text, 'select public.cron_dispatch_alerts()'::text, true),
      ('crm-intake-rate-purge', '43 3 * * *', 'select public.purge_intake_rate()', true),
      ('crm-keep-alive', '17 12 * * *', 'select public.cron_keep_alive()', true)$$,
  'three active jobs: alert retry every 2 min, daily rate-limit purge, daily keep-alive');

-- The role each job runs as may execute its function (the revokes below must not lock it out).
select is(has_function_privilege(j.username, replace(j.command, 'select ', ''), 'execute'), true,
  j.jobname || ' runs as a role allowed to execute its function')
  from cron.job j where j.jobname like 'crm-%';

-- The functions: definer rights, pinned search_path, unreachable from every API role -------------
select is((select prosecdef from pg_proc where oid = to_regprocedure(f)), true,
  f || ' is security definer')
from unnest(array['public.crm_secret(text)', 'public.cron_dispatch_alerts()',
                  'public.cron_keep_alive()', 'public.purge_intake_rate()']) as f;
select is((select proconfig from pg_proc where oid = to_regprocedure(f)), array['search_path=""'],
  f || ' pins an empty search_path')
from unnest(array['public.crm_secret(text)', 'public.crm_base_url(text)',
                  'public.cron_dispatch_alerts()', 'public.cron_keep_alive()',
                  'public.purge_intake_rate()']) as f;
select is(has_function_privilege(r, f, 'execute'), false, r || ' cannot run ' || f)
from unnest(array['anon', 'authenticated', 'service_role']) as r,
     unnest(array['public.crm_secret(text)', 'public.crm_base_url(text)',
                   'public.cron_dispatch_alerts()', 'public.cron_keep_alive()',
                   'public.purge_intake_rate()']) as f;

-- Not configured, one secret at a time: nothing is sent --------------------------------------------
delete from vault.secrets where name like 'crm_%';
select is(public.cron_dispatch_alerts(), null::bigint,
  'with no Vault secrets the alert retry does nothing');
select is(public.cron_keep_alive(), null::bigint,
  'with no Vault secrets the keep-alive does nothing');

select vault.create_secret('https://crm.example.com/', 'crm_app_url');
select is(public.cron_dispatch_alerts(), null::bigint,
  'the alert retry does nothing with the app URL but no dispatch secret');
delete from vault.secrets where name = 'crm_app_url';
select vault.create_secret('t015-dispatch-secret', 'crm_alerts_dispatch_secret');
select is(public.cron_dispatch_alerts(), null::bigint,
  'the alert retry does nothing with the dispatch secret but no app URL');

select vault.create_secret('https://ref.supabase.co', 'crm_supabase_url');
select is(public.cron_keep_alive(), null::bigint,
  'the keep-alive does nothing with the project URL but no publishable key');
delete from vault.secrets where name = 'crm_supabase_url';
select vault.create_secret('sb_publishable_t015', 'crm_supabase_publishable_key');
select is(public.cron_keep_alive(), null::bigint,
  'the keep-alive does nothing with the publishable key but no project URL');

-- Configured --------------------------------------------------------------------------------------
select vault.create_secret('https://crm.example.com/', 'crm_app_url');
select vault.create_secret('https://ref.supabase.co', 'crm_supabase_url');
select vault.create_secret('not-a-crm-setting', 'other_secret');
select vault.create_secret('looks-like-a-crm-setting', 'crmXfoo');

select is(public.crm_secret('crm_app_url'), 'https://crm.example.com/',
  'crm_secret reads a crm_* Vault secret by its exact name');
select is(public.crm_secret('no_such_secret'), null::text, 'an unknown name gives null');
select is(public.crm_secret('app_url'), null::text, 'a name suffix finds nothing');
select is(public.crm_secret('crm_app'), null::text, 'a name prefix finds nothing');
select is(public.crm_secret('other_secret'), null::text,
  'a Vault secret outside crm_* is never returned');
select is(public.crm_secret('crmXfoo'), null::text,
  'the crm_ prefix is literal: crmXfoo is not a crm_* setting');

select is(public.crm_base_url('https://crm.example.com/'), 'https://crm.example.com',
  'an https URL is allowed, trailing slash dropped');
select is(public.crm_base_url('http://127.0.0.1:3000'), 'http://127.0.0.1:3000',
  'a local http URL is allowed for development');
select is(public.crm_base_url('http://crm.example.com'), null::text,
  'a public http URL is refused (the bearer secret would travel in clear text)');
select is(public.crm_base_url('http://127.0.0.1.evil.example'), null::text,
  'a public host that only starts like a local one is refused');
select is(public.crm_base_url('http://localhost.evil.example:3000'), null::text,
  'a public host that only starts like localhost is refused');
select is(public.crm_base_url('https://crm.example.com?x=1'), null::text,
  'a URL with a query string is refused');
select is(public.crm_base_url('ftp://x/https://crm.example.com'), null::text,
  'an https URL hidden inside another scheme is refused');
select is(public.crm_base_url('https://crm.example.com/a?x=1'), null::text,
  'a query string after a path is refused');
select is(public.crm_base_url('https:///x'), null::text, 'an empty host is refused');
select is(public.crm_base_url('http://localhost'), 'http://localhost',
  'local http without a port is allowed');
select is(public.crm_base_url('http://host.docker.internal:3000'), 'http://host.docker.internal:3000',
  'the Docker host address is allowed for local development');
select is(public.crm_base_url('http://hostXdockerXinternal:3000'), null::text,
  'a look-alike of the Docker host address is refused');
select is(public.crm_base_url('https://user@crm.example.com'), null::text,
  'a URL with credentials is refused');
select is(public.crm_base_url('javascript:alert(1)'), null::text, 'anything else is refused');

select isnt(public.cron_dispatch_alerts(), null::bigint, 'the alert retry queues a request');
select is((select row(method, url, timeout_milliseconds)::text
           from net.http_request_queue order by id desc limit 1),
  row('POST', 'https://crm.example.com/api/alerts/dispatch', 10000)::text,
  'it POSTs to the dispatch route with a 10 s timeout');
select is((select headers ->> 'Authorization' from net.http_request_queue order by id desc limit 1),
  'Bearer t015-dispatch-secret', 'it sends the dispatch secret as a bearer token');
select is((select row(headers ->> 'Content-Type', convert_from(body, 'utf8'))::text
           from net.http_request_queue order by id desc limit 1),
  row('application/json', '{}')::text, 'it sends an empty JSON body');

select vault.update_secret((select id from vault.secrets where name = 'crm_app_url'),
                           'http://crm.example.com');
select is(public.cron_dispatch_alerts(), null::bigint,
  'with a public http app URL the alert retry sends nothing');

select isnt(public.cron_keep_alive(), null::bigint, 'the keep-alive queues a request');
select is((select row(method, url, headers ->> 'apikey', timeout_milliseconds)::text
           from net.http_request_queue order by id desc limit 1),
  row('POST', 'https://ref.supabase.co/rest/v1/rpc/keep_alive', 'sb_publishable_t015',
      10000)::text,
  'it calls keep_alive() through the project API with the publishable key');

-- keep_alive() itself: the publishable key's role may run it, it answers true, touches no data.
select is(has_function_privilege('anon', 'public.keep_alive()', 'execute'), true,
  'the publishable key (anon) may call keep_alive()');
select is(has_function_privilege('authenticated', 'public.keep_alive()', 'execute'), false,
  'signed-in users have no reason to call keep_alive()');
select is(has_function_privilege('service_role', 'public.keep_alive()', 'execute'), false,
  'the service role has no reason to call keep_alive()');
set local role anon;
select is(public.keep_alive(), true, 'keep_alive() answers true for the publishable key');
reset role;

-- The purge ---------------------------------------------------------------------------------------
insert into public.intake_rate (key_hash, window_start, count) values
  ('t015-old', now() - interval '1 day 1 minute', 5),
  ('t015-older', now() - interval '3 days', 2),
  ('t015-edge', now() - interval '23 hours 59 minutes', 5),
  ('t015-new', now(), 1);
insert into cron.job_run_details (jobid, runid, command, status, start_time, end_time)
select j.jobid, (select coalesce(max(runid), 0) + 1000 from cron.job_run_details), 't015-old-run',
       'succeeded', now() - interval '7 days 1 hour', now() - interval '7 days 1 hour'
  from cron.job j where j.jobname = 'crm-alert-retry';
insert into cron.job_run_details (jobid, runid, command, status, start_time, end_time)
select j.jobid, (select coalesce(max(runid), 0) + 1000 from cron.job_run_details), 't015-recent-run',
       'succeeded', now() - interval '6 days 23 hours', now() - interval '6 days 23 hours'
  from cron.job j where j.jobname = 'crm-alert-retry';
-- A long run that started over 7 days ago but ended within them: kept (age counts from its end).
insert into cron.job_run_details (jobid, runid, command, status, start_time, end_time)
select j.jobid, (select coalesce(max(runid), 0) + 1000 from cron.job_run_details), 't015-long-run',
       'succeeded', now() - interval '8 days', now() - interval '6 days'
  from cron.job j where j.jobname = 'crm-alert-retry';
-- An old run of another job: deleted too (the trim covers every job's records).
insert into cron.job_run_details (jobid, runid, command, status, start_time, end_time)
select j.jobid, (select coalesce(max(runid), 0) + 1000 from cron.job_run_details), 't015-other-job-run',
       'succeeded', now() - interval '9 days', now() - interval '9 days'
  from cron.job j where j.jobname = 'crm-keep-alive';

select set_config('t.expected',
  (select count(*)::text from public.intake_rate where window_start < now() - interval '1 day'), true);
select is(public.purge_intake_rate(), current_setting('t.expected')::int,
  'the purge returns exactly the number of rate-limit rows it deleted');
select is((select count(*)::int from public.intake_rate where key_hash in ('t015-old', 't015-older')), 0,
  'rate-limit windows older than a day are deleted');
select is((select count(*)::int from public.intake_rate where key_hash in ('t015-edge', 't015-new')), 2,
  'windows younger than a day are kept');
select is((select count(*)::int from cron.job_run_details where command = 't015-old-run'), 0,
  'cron run records older than 7 days are deleted');
select is((select count(*)::int from cron.job_run_details where command = 't015-recent-run'), 1,
  'cron run records younger than 7 days are kept');
select is((select count(*)::int from cron.job_run_details where command = 't015-long-run'), 1,
  'a run that ended within 7 days is kept, however long ago it started');
select is((select count(*)::int from cron.job_run_details where command = 't015-other-job-run'), 0,
  'old run records of every job are deleted, not only the alert job''s');

select * from finish();
rollback;
