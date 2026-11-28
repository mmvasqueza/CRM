-- T008 — AC26: two members claim the same unassigned lead at the same moment; exactly one wins,
-- the other is told it was already taken. A real race needs two sessions, so this file opens two
-- extra connections with dblink. Their fixtures must be committed to be visible to each other, so
-- they use their own ids and are deleted at the start (left-overs) and at the end.
-- The same harness proves the row locks in set_lead_status (FOR UPDATE) and assign_lead (FOR SHARE),
-- the last-admin advisory lock (T005, AC27) and the same-email insert race in submit_enquiry (T007,
-- AC6): without them, a change committed by another session in between would be ignored.
-- The fixtures include an admin; to delete it when no other active admin exists, cleanup switches
-- the last-admin trigger off and on again inside one transaction (all or nothing).
-- The connection uses the LOCAL Supabase default password (postgres/postgres) — the same value as
-- the local DB_URL printed by `supabase start`; it is not a secret and exists only on local/CI stacks.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(18);

select set_config('race.conn', format(
  'host=%s port=%s dbname=%s user=postgres password=postgres',
  coalesce(host(inet_server_addr()), 'localhost'), coalesce(inet_server_port(), 5432),
  current_database()), true);

select extensions.dblink_connect('race_a', current_setting('race.conn'));
select extensions.dblink_connect('race_b', current_setting('race.conn'));

-- Committed fixtures (on race_a): two active sales members, two admins and one unassigned lead.
select extensions.dblink_exec('race_a', $sql$
  begin;
  alter table public.members disable trigger members_keep_an_admin;
  delete from public.leads where id = '00000000-0000-0000-0000-0000000000c9'
                              or email_normalized = 'race-intake@example.com';
  delete from auth.users where id in ('00000000-0000-0000-0000-0000000000c1',
                                      '00000000-0000-0000-0000-0000000000c2',
                                      '00000000-0000-0000-0000-0000000000c3',
                                      '00000000-0000-0000-0000-0000000000c4');
  alter table public.members enable trigger members_keep_an_admin;
  commit;
  insert into auth.users (id, email) values
    ('00000000-0000-0000-0000-0000000000c1', 'race-a@example.com'),
    ('00000000-0000-0000-0000-0000000000c2', 'race-b@example.com'),
    ('00000000-0000-0000-0000-0000000000c3', 'race-admin@example.com'),
    ('00000000-0000-0000-0000-0000000000c4', 'race-admin2@example.com');
  insert into public.members (user_id, email, role) values
    ('00000000-0000-0000-0000-0000000000c1', 'race-a@example.com', 'sales'),
    ('00000000-0000-0000-0000-0000000000c2', 'race-b@example.com', 'sales'),
    ('00000000-0000-0000-0000-0000000000c3', 'race-admin@example.com', 'admin'),
    ('00000000-0000-0000-0000-0000000000c4', 'race-admin2@example.com', 'admin');
  insert into public.leads (id, email_normalized, name, company, language, consent_at, consent_version)
  values ('00000000-0000-0000-0000-0000000000c9', 'race@example.com', 'Race', 'R', 'es', now(), 'v1');
$sql$);

-- Session A claims inside an open transaction: it holds the lead's row until it commits.
select extensions.dblink_exec('race_a', $sql$
  begin;
  set local role authenticated;
  set local request.jwt.claims to
    '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}';
  do $d$ begin perform public.claim_lead('00000000-0000-0000-0000-0000000000c9'); end $d$;
$sql$);

-- Session B claims the same lead at the same time (sent without waiting for the answer).
select extensions.dblink_exec('race_b', $sql$
  begin;
  set local role authenticated;
  set local request.jwt.claims to
    '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}';
$sql$);
select extensions.dblink_send_query('race_b',
  $sql$select 'claimed'::text from public.claim_lead('00000000-0000-0000-0000-0000000000c9')$sql$);
select pg_sleep(0.5);

select is(extensions.dblink_is_busy('race_b'), 1,
  'while the first claim is not committed, the second claim waits on the lead');

select extensions.dblink_exec('race_a', 'commit');

-- Collect B's answer without raising here, then read its error.
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
-- A second call drains the end of the result, so the connection is ready for the next command.
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select matches(extensions.dblink_error_message('race_b'), 'ALREADY_TAKEN',
  'the second claimer is told the lead was already taken (AC26)');
select extensions.dblink_exec('race_b', 'rollback', false);

select is(
  (select owner_id from public.leads where id = '00000000-0000-0000-0000-0000000000c9'),
  '00000000-0000-0000-0000-0000000000c1'::uuid,
  'the first claimer owns the lead; the second did not overwrite it');

-- And the other way round: when the first claimer gives up (rolls back), the waiting one wins.
-- Sent alone: in one string with BEGIN it would join A's transaction and be rolled back with it.
select extensions.dblink_exec('race_a',
  $sql$update public.leads set owner_id = null where id = '00000000-0000-0000-0000-0000000000c9'$sql$);
select extensions.dblink_exec('race_a', $sql$
  begin;
  set local role authenticated;
  set local request.jwt.claims to
    '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}';
  do $d$ begin perform public.claim_lead('00000000-0000-0000-0000-0000000000c9'); end $d$;
$sql$);
select extensions.dblink_exec('race_b', $sql$
  begin;
  set local role authenticated;
  set local request.jwt.claims to
    '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}';
$sql$);
select extensions.dblink_send_query('race_b',
  $sql$select 'claimed'::text from public.claim_lead('00000000-0000-0000-0000-0000000000c9')$sql$);
select pg_sleep(0.5);
select extensions.dblink_exec('race_a', 'rollback');
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
-- A second call drains the end of the result, so the connection is ready for the next command.
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select is(extensions.dblink_error_message('race_b'), 'OK',
  'if the first claim is rolled back, the waiting claim succeeds');
select extensions.dblink_exec('race_b', 'commit');
select is(
  (select owner_id from public.leads where id = '00000000-0000-0000-0000-0000000000c9'),
  '00000000-0000-0000-0000-0000000000c2'::uuid,
  'and the waiting claimer becomes the owner');

-- Status vs reassignment (AC11): c1 owns the lead and changes its status while another session is
-- moving it to c2. set_lead_status reads the owner FOR UPDATE, so it waits, sees c2, and refuses.
select extensions.dblink_exec('race_a',
  $sql$update public.leads set owner_id = '00000000-0000-0000-0000-0000000000c1', status = 'new'
       where id = '00000000-0000-0000-0000-0000000000c9'$sql$);
select extensions.dblink_exec('race_a', $sql$
  begin;
  update public.leads set owner_id = '00000000-0000-0000-0000-0000000000c2'
   where id = '00000000-0000-0000-0000-0000000000c9';
$sql$);
select extensions.dblink_exec('race_b', $sql$
  begin;
  set local role authenticated;
  set local request.jwt.claims to
    '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}';
$sql$);
select extensions.dblink_send_query('race_b',
  $sql$select 'changed'::text
         from public.set_lead_status('00000000-0000-0000-0000-0000000000c9', 'qualified')$sql$);
select pg_sleep(0.5);
select is(extensions.dblink_is_busy('race_b'), 1,
  'a status change waits while the lead is being reassigned');
select extensions.dblink_exec('race_a', 'commit');
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select matches(extensions.dblink_error_message('race_b'), 'FORBIDDEN',
  'once the lead was moved to someone else, its former owner is refused (AC11)');
select extensions.dblink_exec('race_b', 'rollback', false);
select is(
  (select status from public.leads where id = '00000000-0000-0000-0000-0000000000c9'), 'new',
  'and the status did not change');

-- Assignment vs deactivation (AC13): an admin gives the lead to c2 while another session is
-- deactivating c2. assign_lead reads the member FOR SHARE, so it waits, sees c2 inactive, and refuses.
select extensions.dblink_exec('race_a',
  $sql$update public.leads set owner_id = '00000000-0000-0000-0000-0000000000c1'
       where id = '00000000-0000-0000-0000-0000000000c9'$sql$);
select extensions.dblink_exec('race_a', $sql$
  begin;
  update public.members set active = false
   where user_id = '00000000-0000-0000-0000-0000000000c2';
$sql$);
select extensions.dblink_exec('race_b', $sql$
  begin;
  set local role authenticated;
  set local request.jwt.claims to
    '{"sub":"00000000-0000-0000-0000-0000000000c3","role":"authenticated"}';
$sql$);
select extensions.dblink_send_query('race_b',
  $sql$select 'assigned'::text from public.assign_lead('00000000-0000-0000-0000-0000000000c9',
                                                    '00000000-0000-0000-0000-0000000000c2')$sql$);
select pg_sleep(0.5);
select is(extensions.dblink_is_busy('race_b'), 1,
  'an assignment waits while the new owner is being deactivated');
select extensions.dblink_exec('race_a', 'commit');
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select matches(extensions.dblink_error_message('race_b'), 'INACTIVE_MEMBER',
  'a member deactivated in the meantime cannot receive the lead');
select extensions.dblink_exec('race_b', 'rollback', false);
select is(
  (select owner_id from public.leads where id = '00000000-0000-0000-0000-0000000000c9'),
  '00000000-0000-0000-0000-0000000000c1'::uuid,
  'and the lead stays with its owner');

-- Two admins demoted at the same moment (T005, AC27): c3 and c4 are the only active admins. The
-- trigger's advisory lock makes the second change wait for the first, then see it and refuse.
select extensions.dblink_exec('race_a', $sql$
  begin;
  update public.members set role = 'sales'
   where user_id = '00000000-0000-0000-0000-0000000000c3';
$sql$);
select extensions.dblink_send_query('race_b',
  $sql$update public.members set role = 'sales'
        where user_id = '00000000-0000-0000-0000-0000000000c4'$sql$);
select pg_sleep(0.5);
select is(extensions.dblink_is_busy('race_b'), 1,
  'a second admin demotion waits while the first is not committed');
select extensions.dblink_exec('race_a', 'commit');
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select matches(extensions.dblink_error_message('race_b'), 'LAST_ADMIN',
  'then it sees the first demotion and is refused: an active admin always remains (AC27)');
select is(
  (select count(*)::int from public.members where role = 'admin' and active
     and user_id in ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000c4')),
  1, 'exactly one of the two admins is still an active admin');

-- Two enquiries for the same new email at the same moment (T007, AC6): the second waits for the
-- first insert, finds the new lead and merges into it; nobody gets an error and nothing is lost.
select extensions.dblink_exec('race_a', $sql$
  begin;
  set local role service_role;
  do $d$ begin perform public.submit_enquiry('{"name":"Race","company":"R","email":"Race-Intake@Example.com","challenge":"Hello",
            "language":"es","consent_at":"2026-11-28T10:00:00Z","consent_version":"v1"}'::jsonb); end $d$;
$sql$);
select extensions.dblink_exec('race_b', $sql$
  begin;
  set local role service_role;
$sql$);
select extensions.dblink_send_query('race_b', $sql$
  select merged::text from public.submit_enquiry('{"name":"Race","company":"R","email":"Race-Intake@Example.com","challenge":"Hello",
            "language":"es","consent_at":"2026-11-28T10:00:00Z","consent_version":"v1"}'::jsonb)
$sql$);
select pg_sleep(0.5);
select is(extensions.dblink_is_busy('race_b'), 1,
  'a second enquiry for the same new email waits for the first');
select extensions.dblink_exec('race_a', 'commit');
select is(
  (select array_agg(r) from extensions.dblink_get_result('race_b', false) as t(r text)),
  array['true'], 'the second enquiry merges into the lead the first one created (AC6)');
select count(*) from extensions.dblink_get_result('race_b', false) as t(r text);
select extensions.dblink_exec('race_b', 'commit');
select is(
  (select count(*)::int from public.leads where email_normalized = 'race-intake@example.com'), 1,
  'there is one lead for that email');
select is(
  (select count(*)::int from public.enquiries e join public.leads l on l.id = e.lead_id
    where l.email_normalized = 'race-intake@example.com'), 2,
  'and it holds both enquiries');

-- Clean up the committed fixtures.
select extensions.dblink_exec('race_a', $sql$
  begin;
  alter table public.members disable trigger members_keep_an_admin;
  delete from public.leads where id = '00000000-0000-0000-0000-0000000000c9'
                              or email_normalized = 'race-intake@example.com';
  delete from auth.users where id in ('00000000-0000-0000-0000-0000000000c1',
                                      '00000000-0000-0000-0000-0000000000c2',
                                      '00000000-0000-0000-0000-0000000000c3',
                                      '00000000-0000-0000-0000-0000000000c4');
  alter table public.members enable trigger members_keep_an_admin;
  commit;
$sql$);
select extensions.dblink_disconnect('race_a');
select extensions.dblink_disconnect('race_b');

select * from finish();
rollback;
