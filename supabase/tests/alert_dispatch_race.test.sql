-- T014 — two dispatchers at the same moment never claim the same alert job, and the second one
-- does not wait for the first (FOR UPDATE SKIP LOCKED). A real race needs two sessions, so this
-- file opens two extra connections with dblink, like lead_claim_race.test.sql. Its fixtures must
-- be committed to be visible to both, so they use their own ids and are deleted at the start
-- (left-overs) and at the end.
-- The connection uses the LOCAL Supabase default password (postgres/postgres) — the same value as
-- the local DB_URL printed by `supabase start`; it is not a secret and exists only on local/CI stacks.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(6);

select set_config('race.conn', format(
  'host=%s port=%s dbname=%s user=postgres password=postgres',
  coalesce(host(inet_server_addr()), 'localhost'), coalesce(inet_server_port(), 5432),
  current_database()), true);

select extensions.dblink_connect('disp_a', current_setting('race.conn'));
select extensions.dblink_connect('disp_b', current_setting('race.conn'));

-- Committed fixtures (on disp_a): one active member, one lead, two due jobs (k1 older than k2).
select extensions.dblink_exec('disp_a', $sql$
  delete from public.leads where id = '00000000-0000-0000-0000-0000000000b9';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000b1';
  insert into auth.users (id, email) values
    ('00000000-0000-0000-0000-0000000000b1', 'dispatch-race@example.com');
  insert into public.members (user_id, email, role) values
    ('00000000-0000-0000-0000-0000000000b1', 'dispatch-race@example.com', 'sales');
  insert into public.leads (id, email_normalized, name, company, language, consent_at, consent_version)
  values ('00000000-0000-0000-0000-0000000000b9', 'dispatch-race-lead@example.com', 'Race', 'R',
          'es', now(), 'v1');
  insert into public.alert_jobs (id, lead_id, recipient_id, kind, next_attempt_at, created_at) values
    ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-0000000000b9',
     '00000000-0000-0000-0000-0000000000b1', 'new_lead', '2000-01-01 00:00:00+00', '2000-01-01 00:00:00+00'),
    ('00000000-0000-0000-0000-0000000000b5', '00000000-0000-0000-0000-0000000000b9',
     '00000000-0000-0000-0000-0000000000b1', 'new_lead', '2000-01-01 00:00:01+00', '2000-01-01 00:00:01+00');
$sql$);

-- Dispatcher A claims one job inside an open transaction: it holds that row until it commits.
-- The clock is far in the past, so only these two fixture jobs (due in 2000) can be claimed.
select extensions.dblink_exec('disp_a', $sql$
  begin;
  set local role service_role;
  create temporary table t_a as
    select job_id from public.claim_alert_jobs(1, '2000-01-01 00:01:00+00');
$sql$);
select is(
  (select job_id from extensions.dblink('disp_a', 'select job_id from t_a') as t(job_id uuid)),
  '00000000-0000-0000-0000-0000000000b4'::uuid,
  'dispatcher A claims the oldest due job');

-- Dispatcher B claims at the same moment, while A has not committed.
-- A statement timeout on B: if a regression made it wait for A, the suite fails instead of hanging.
select extensions.dblink_exec('disp_b',
  'begin; set local role service_role; set local statement_timeout = ''10s'';');
select extensions.dblink_send_query('disp_b',
  $sql$select job_id from public.claim_alert_jobs(10, '2000-01-01 00:01:00+00')$sql$);
-- Poll up to 5 s: a correct (SKIP LOCKED) claim finishes well within that even on a slow
-- machine, while a claim that waits for A's lock stays busy until A commits below.
do $$
declare
  v_started timestamptz := clock_timestamp();
begin
  while extensions.dblink_is_busy('disp_b') = 1
        and clock_timestamp() - v_started < interval '5 seconds' loop
    perform pg_sleep(0.05);
  end loop;
end $$;

select is(extensions.dblink_is_busy('disp_b'), 0,
  'dispatcher B does not wait for the row dispatcher A holds (SKIP LOCKED)');

-- A commits before B's answer is read, so a B that wrongly waited is released, never stuck.
select extensions.dblink_exec('disp_a', 'commit');

create temporary table t_b as
  select job_id from extensions.dblink_get_result('disp_b') as t(job_id uuid);
select * from extensions.dblink_get_result('disp_b') as t(job_id uuid);

select results_eq($$select job_id from t_b$$,
  $$values ('00000000-0000-0000-0000-0000000000b5'::uuid)$$,
  'dispatcher B gets only the other job, never the one A holds');

select extensions.dblink_exec('disp_b', 'commit');

-- Both claims are now committed: each job was leased exactly once.
select results_eq(
  $$select id, attempts from public.alert_jobs
     where id in ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-0000000000b5')
     order by id$$,
  $$values ('00000000-0000-0000-0000-0000000000b4'::uuid, 1),
           ('00000000-0000-0000-0000-0000000000b5'::uuid, 1)$$,
  'each job was claimed once (attempts = 1 on both)');

-- A third claim during the leases gets nothing.
select is(
  (select count(*)::int from extensions.dblink('disp_b',
     $sql$select job_id from public.claim_alert_jobs(10, '2000-01-01 00:02:00+00')$sql$)
     as t(job_id uuid)),
  0, 'while both leases run, a third dispatcher claims nothing');

-- Clean up the committed fixtures.
select extensions.dblink_exec('disp_a', $sql$
  delete from public.leads where id = '00000000-0000-0000-0000-0000000000b9';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000b1';
$sql$);
select is((select count(*)::int from public.alert_jobs
           where id in ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-0000000000b5')),
  0, 'the committed fixtures are gone');

select extensions.dblink_disconnect('disp_a');
select extensions.dblink_disconnect('disp_b');

select * from finish();
rollback;
