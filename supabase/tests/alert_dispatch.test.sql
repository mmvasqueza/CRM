-- T014 — claim_alert_jobs and finish_alert_job (AC21, AC22, AC29).
-- Runs with `supabase test db`; everything happens inside one transaction that is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(53);

set local statement_timeout = '15s';

-- Fixtures -----------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'alert-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000e2', 'alert-sales@example.com'),
  ('00000000-0000-0000-0000-0000000000e3', 'alert-gone@example.com');
insert into public.members (user_id, email, role, active) values
  ('00000000-0000-0000-0000-0000000000e1', 'alert-admin@example.com', 'admin', true),
  ('00000000-0000-0000-0000-0000000000e2', 'alert-sales@example.com', 'sales', true),
  ('00000000-0000-0000-0000-0000000000e3', 'alert-gone@example.com', 'sales', false);

insert into public.leads (id, email_normalized, name, company, service, phone, language,
                          consent_at, consent_version)
values ('00000000-0000-0000-0000-0000000000e9', 'private@example.com', 'Ana Lead', 'Acme SA',
        'web', '+505 8888 0000', 'es', now(), 'v1');

-- T = the clock the tests pass in. Jobs are due when next_attempt_at <= T.
select set_config('t.now', '2026-11-30 12:00:00+00', true);

insert into public.alert_jobs (id, lead_id, recipient_id, kind, status, next_attempt_at, created_at)
values
  -- j1, j2: due, active recipients (j1 older)
  ('00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-0000000000e9',
   '00000000-0000-0000-0000-0000000000e1', 'new_lead', 'pending',
   '2026-11-30 11:59:00+00', '2026-11-30 11:58:00+00'),
  ('00000000-0000-0000-0000-00000000a002', '00000000-0000-0000-0000-0000000000e9',
   '00000000-0000-0000-0000-0000000000e2', 'repeat_enquiry', 'pending',
   '2026-11-30 11:59:30+00', '2026-11-30 11:59:00+00'),
  -- j3: pending but not due yet
  ('00000000-0000-0000-0000-00000000a003', '00000000-0000-0000-0000-0000000000e9',
   '00000000-0000-0000-0000-0000000000e1', 'new_lead', 'pending',
   '2026-11-30 12:30:00+00', '2026-11-30 11:00:00+00'),
  -- j4: already sent; j6: already failed
  ('00000000-0000-0000-0000-00000000a004', '00000000-0000-0000-0000-0000000000e9',
   '00000000-0000-0000-0000-0000000000e1', 'new_lead', 'sent',
   '2026-11-30 10:00:00+00', '2026-11-30 10:00:00+00'),
  ('00000000-0000-0000-0000-00000000a006', '00000000-0000-0000-0000-0000000000e9',
   '00000000-0000-0000-0000-0000000000e2', 'new_lead', 'failed',
   '2026-11-30 10:00:00+00', '2026-11-30 10:00:00+00'),
  -- j5: due, but the recipient is deactivated
  ('00000000-0000-0000-0000-00000000a005', '00000000-0000-0000-0000-0000000000e9',
   '00000000-0000-0000-0000-0000000000e3', 'new_lead', 'pending',
   '2026-11-30 11:00:00+00', '2026-11-30 11:00:00+00'),
  -- j8: already sent to a member who was deactivated later — history must stay as it was
  ('00000000-0000-0000-0000-00000000a008', '00000000-0000-0000-0000-0000000000e9',
   '00000000-0000-0000-0000-0000000000e3', 'new_lead', 'sent',
   '2026-11-30 09:00:00+00', '2026-11-30 09:00:00+00');

-- j9: pending, first tried 24 h before T and stuck (every attempt died before recording a result)
insert into public.alert_jobs (id, lead_id, recipient_id, kind, status, attempts, next_attempt_at,
                               first_attempt_at, created_at)
values ('00000000-0000-0000-0000-00000000a009', '00000000-0000-0000-0000-0000000000e9',
        '00000000-0000-0000-0000-0000000000e1', 'new_lead', 'pending', 7,
        '2026-11-30 11:00:00+00', '2026-11-29 12:00:00+00', '2026-11-29 11:59:00+00'),
       -- j11: SENT, first tried two days before T — history must stay as it was
       ('00000000-0000-0000-0000-00000000a011', '00000000-0000-0000-0000-0000000000e9',
        '00000000-0000-0000-0000-0000000000e1', 'new_lead', 'sent', 1,
        '2026-11-28 12:05:00+00', '2026-11-28 12:00:00+00', '2026-11-28 11:59:00+00'),
       -- j12: first tried 25 h before T but still leased by another dispatcher (until T + 3 min)
       ('00000000-0000-0000-0000-00000000a012', '00000000-0000-0000-0000-0000000000e9',
        '00000000-0000-0000-0000-0000000000e2', 'new_lead', 'pending', 9,
        '2026-11-30 12:03:00+00', '2026-11-29 11:00:00+00', '2026-11-29 10:59:00+00'),
       -- j10: first tried 23 h 30 min before T — still inside the 24 h window, retried normally
       ('00000000-0000-0000-0000-00000000a010', '00000000-0000-0000-0000-0000000000e9',
        '00000000-0000-0000-0000-0000000000e2', 'new_lead', 'pending', 6,
        '2026-11-30 11:00:00+00', '2026-11-29 12:30:00+00', '2026-11-29 12:29:00+00');

create temporary table t_claim (round int, job_id uuid, kind text, attempt int,
  first_attempt_at timestamptz, lead_id uuid, lead_name text, lead_company text,
  lead_service text, received_at timestamptz, recipient_email text, claimed_at timestamptz);
grant all on t_claim to service_role;

-- Shape and privileges -----------------------------------------------------------------------------
select function_returns('public', 'claim_alert_jobs', array['integer', 'timestamp with time zone'],
  'setof record', 'claim_alert_jobs(integer, timestamptz) returns a table');
select function_returns('public', 'finish_alert_job',
  array['uuid', 'integer', 'text', 'timestamp with time zone', 'text'], 'boolean',
  'finish_alert_job(...) returns a boolean');
select is((select prosecdef from pg_proc
           where oid = 'public.claim_alert_jobs(integer, timestamptz)'::regprocedure),
  true, 'claim_alert_jobs is security definer');
select is((select proconfig from pg_proc
           where oid = 'public.claim_alert_jobs(integer, timestamptz)'::regprocedure),
  array['search_path=""'], 'claim_alert_jobs pins an empty search_path');
select is((select proconfig from pg_proc
           where oid = 'public.finish_alert_job(uuid, integer, text, timestamptz, text)'::regprocedure),
  array['search_path=""'], 'finish_alert_job pins an empty search_path');

set local role anon;
select throws_ok($$select * from public.claim_alert_jobs(10, now())$$, '42501', null,
  'a signed-out visitor cannot claim alert jobs');
select throws_ok($$select public.finish_alert_job(gen_random_uuid(), 1, 'sent', null, null)$$,
  '42501', null, 'a signed-out visitor cannot finish alert jobs');
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
select throws_ok($$select * from public.claim_alert_jobs(10, now())$$, '42501', null,
  'even an active admin cannot claim alert jobs directly');
select throws_ok($$select public.finish_alert_job(gen_random_uuid(), 1, 'sent', null, null)$$,
  '42501', null, 'even an active admin cannot finish alert jobs directly');
reset role;

set local role service_role;

-- Input checks -------------------------------------------------------------------------------------
select throws_ok($$select * from public.claim_alert_jobs(0, now())$$, 'P0001', 'INVALID',
  'a limit of 0 is refused');
select throws_ok($$select * from public.claim_alert_jobs(101, now())$$, 'P0001', 'INVALID',
  'a limit above 100 is refused');
select lives_ok($$select * from public.claim_alert_jobs(100, '2000-01-01 00:00:00+00')$$,
  'a limit of 100 is allowed');
select throws_ok($$select * from public.claim_alert_jobs(null, now())$$, 'P0001', 'INVALID',
  'a null limit is refused');

-- First claim at T ---------------------------------------------------------------------------------
insert into t_claim
select 1, * from public.claim_alert_jobs(10, current_setting('t.now')::timestamptz);

select results_eq($$select job_id from t_claim where round = 1 order by job_id$$,
  $$values ('00000000-0000-0000-0000-00000000a001'::uuid), ('00000000-0000-0000-0000-00000000a002'::uuid),
           ('00000000-0000-0000-0000-00000000a010'::uuid)$$,
  'only the due pending jobs of active recipients are claimed');

select is((select row(kind, attempt, lead_id, lead_name, lead_company, lead_service, recipient_email)::text
           from t_claim where job_id = '00000000-0000-0000-0000-00000000a001'),
  row('new_lead', 1, '00000000-0000-0000-0000-0000000000e9'::uuid, 'Ana Lead', 'Acme SA', 'web',
      'alert-admin@example.com')::text,
  'a claim returns what the email needs and the recipient address');
select is((select kind from t_claim where job_id = '00000000-0000-0000-0000-00000000a002'),
  'repeat_enquiry', 'the job kind comes back as stored');
select is((select received_at from t_claim where job_id = '00000000-0000-0000-0000-00000000a001'),
  '2026-11-30 11:58:00+00'::timestamptz, 'received_at is the moment the job was created');
select is((select first_attempt_at from t_claim where job_id = '00000000-0000-0000-0000-00000000a001'),
  current_setting('t.now')::timestamptz, 'the first attempt time is the claim clock');
select is((select distinct claimed_at from t_claim where round = 1),
  current_setting('t.now')::timestamptz, 'the claim reports the clock it used');

-- What a claim returns carries no private field of the enquirer.
select is((select count(*)::int from information_schema.parameters p
           join information_schema.routines r using (specific_schema, specific_name)
           where r.routine_schema = 'public' and r.routine_name = 'claim_alert_jobs'
             and p.parameter_mode = 'OUT'
             and (p.parameter_name like '%phone%' or p.parameter_name like '%challenge%'
                  or p.parameter_name in ('email', 'lead_email', 'email_normalized'))),
  0, 'no enquirer email, phone or challenge column is returned');

select is((select row(status, attempts, first_attempt_at, next_attempt_at)::text
           from public.alert_jobs where id = '00000000-0000-0000-0000-00000000a001'),
  row('pending', 1, current_setting('t.now')::timestamptz,
      current_setting('t.now')::timestamptz + interval '5 minutes')::text,
  'a claimed job stays pending, attempts + 1, leased for 5 minutes');
select is((select row(status, last_error_code, attempts)::text
           from public.alert_jobs where id = '00000000-0000-0000-0000-00000000a005'),
  row('failed', 'RECIPIENT_INACTIVE', 0)::text,
  'a due job for a deactivated member ends failed, never sent');
select is((select status from public.alert_jobs where id = '00000000-0000-0000-0000-00000000a004'),
  'sent', 'a sent job is never claimed again');
select is((select row(status, last_error_code)::text from public.alert_jobs
           where id = '00000000-0000-0000-0000-00000000a008'),
  row('sent', null::text)::text,
  'a job already sent to a member deactivated later keeps its history (sent, no error)');
select is((select row(status, last_error_code, attempts)::text from public.alert_jobs
           where id = '00000000-0000-0000-0000-00000000a009'),
  row('failed', 'EXPIRED', 7)::text,
  'a job first tried 24 h ago is given up by the claim itself, never retried again (AC29)');
select is((select row(status, last_error_code)::text from public.alert_jobs
           where id = '00000000-0000-0000-0000-00000000a011'),
  row('sent', null::text)::text,
  'a job sent long ago is never turned into an expired failure (history kept)');
select is((select row(status, last_error_code, attempts)::text from public.alert_jobs
           where id = '00000000-0000-0000-0000-00000000a012'),
  row('pending', null::text, 9)::text,
  'a 24 h-old job still leased by another dispatcher is left alone (not expired, not claimed)');
-- Done with j12: give it up so the later checks see only their own jobs.
select public.finish_alert_job('00000000-0000-0000-0000-00000000a012', 9, 'failed', null, 'TEST');
select is((select row(status, attempts)::text from public.alert_jobs
           where id = '00000000-0000-0000-0000-00000000a010'),
  row('pending', 7)::text,
  'a job first tried 23 h 30 min ago is still claimed for another attempt');
-- Done with j10: record it sent so the lease checks below see only j1 and j2.
select public.finish_alert_job('00000000-0000-0000-0000-00000000a010', 7, 'sent', null, null);
select is((select status from public.alert_jobs where id = '00000000-0000-0000-0000-00000000a006'),
  'failed', 'a failed job is never claimed again');

-- The lease: a second dispatcher during the lease gets nothing -------------------------------------
select is((select count(*)::int from public.claim_alert_jobs(10,
            current_setting('t.now')::timestamptz + interval '4 minutes 59 seconds')
           where job_id in ('00000000-0000-0000-0000-00000000a001',
                            '00000000-0000-0000-0000-00000000a002')),
  0, 'while the lease runs, the same jobs are not claimed again (no double send)');

-- After the lease the jobs come back, with the first attempt time kept ----------------------------
insert into t_claim
select 2, * from public.claim_alert_jobs(1,
  current_setting('t.now')::timestamptz + interval '5 minutes');
select is((select count(*)::int from t_claim where round = 2), 1,
  'the limit caps how many are claimed');
select is((select row(job_id, attempt, first_attempt_at)::text from t_claim where round = 2),
  row('00000000-0000-0000-0000-00000000a001'::uuid, 2, current_setting('t.now')::timestamptz)::text,
  'after the lease the oldest-due job is claimed again: attempt 2, first attempt time kept');

insert into t_claim
select 3, * from public.claim_alert_jobs(10,
  current_setting('t.now')::timestamptz + interval '5 minutes');
select results_eq($$select job_id, attempt from t_claim where round = 3$$,
  $$values ('00000000-0000-0000-0000-00000000a002'::uuid, 2)$$,
  'the remaining expired lease is claimed by the next call');

-- finish_alert_job ---------------------------------------------------------------------------------
select is(public.finish_alert_job('00000000-0000-0000-0000-00000000a001', 1, 'sent', null, null),
  false, 'a finish with a stale attempt number (lease lost) does nothing');
select is((select status from public.alert_jobs where id = '00000000-0000-0000-0000-00000000a001'),
  'pending', 'the job is untouched by the stale finish');

-- An error code passed with a send is ignored: a sent job carries no error.
select is(public.finish_alert_job('00000000-0000-0000-0000-00000000a001', 2, 'sent', null, 'HTTP_500'),
  true, 'the lease holder records a send');
select is((select row(status, last_error_code)::text from public.alert_jobs
           where id = '00000000-0000-0000-0000-00000000a001'),
  row('sent', null::text)::text, 'a sent job is marked sent with no error code');
select is(public.finish_alert_job('00000000-0000-0000-0000-00000000a001', 2, 'retry',
            now(), 'HTTP_500'),
  false, 'a finished job cannot be finished again');

select is(public.finish_alert_job('00000000-0000-0000-0000-00000000a002', 2, 'retry',
            '2026-11-30 12:06:00+00', 'HTTP_500'),
  true, 'the lease holder records a retry');
select is((select row(status, attempts, next_attempt_at, last_error_code)::text
           from public.alert_jobs where id = '00000000-0000-0000-0000-00000000a002'),
  row('pending', 2, '2026-11-30 12:06:00+00'::timestamptz, 'HTTP_500')::text,
  'a retried job is pending again, due at the given time, with the error code');
select is((select count(*)::int from public.claim_alert_jobs(10, '2026-11-30 12:05:59+00')
           where job_id = '00000000-0000-0000-0000-00000000a002'),
  0, 'a retried job is not due before its next attempt time');

select is(public.finish_alert_job('00000000-0000-0000-0000-00000000a002', 2, 'failed', null,
            repeat('E', 150)),
  true, 'the lease holder can give a job up');
select is((select row(status, char_length(last_error_code))::text from public.alert_jobs
           where id = '00000000-0000-0000-0000-00000000a002'),
  row('failed', 100)::text, 'a failed job is marked failed; its error code is cut to 100 characters');
select is((select count(*)::int from public.claim_alert_jobs(100, '2026-11-30 12:10:00+00')
           where job_id = '00000000-0000-0000-0000-00000000a002'),
  0, 'a failed job is never claimed again');

select throws_ok($$select public.finish_alert_job('00000000-0000-0000-0000-00000000a003', 1, 'oops', null, null)$$,
  'P0001', 'INVALID', 'an unknown outcome is refused');
select throws_ok($$select public.finish_alert_job('00000000-0000-0000-0000-00000000a003', 1, null, null, null)$$,
  'P0001', 'INVALID', 'a null outcome is refused');
select throws_ok($$select public.finish_alert_job('00000000-0000-0000-0000-00000000a003', 1, 'retry', null, 'X')$$,
  'P0001', 'INVALID', 'a retry without a next attempt time is refused');
select is(public.finish_alert_job(gen_random_uuid(), 1, 'sent', null, null), false,
  'finishing an unknown job does nothing');

-- Later, once j1 is sent and j2 given up, only the job that has meanwhile become due is claimed.
select results_eq(
  $$select job_id, attempt from public.claim_alert_jobs(10, '2026-11-30 12:30:00+00')$$,
  $$values ('00000000-0000-0000-0000-00000000a003'::uuid, 1)$$,
  'a later claim picks up only the job that has become due');
select is((select row(status, attempts)::text from public.alert_jobs
           where id = '00000000-0000-0000-0000-00000000a003'),
  row('pending', 1)::text, 'that job is now leased too');

-- Without a clock the claim uses the database's own now() (jobs are created with it too, so an
-- app server whose clock runs behind can never see a fresh job as not due yet).
insert into public.alert_jobs (id, lead_id, recipient_id, kind, created_at)
values ('00000000-0000-0000-0000-00000000a007', '00000000-0000-0000-0000-0000000000e9',
        '00000000-0000-0000-0000-0000000000e1', 'new_lead', now());
select is((select claimed_at from public.claim_alert_jobs(100)
           where job_id = '00000000-0000-0000-0000-00000000a007'),
  now(), 'without a clock, a job created just now is due and claimed at the database time');

reset role;

-- Nobody signed in can change a job directly (the dispatcher's functions are the only way).
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
select throws_ok($$update public.alert_jobs set status = 'sent'$$, '42501', null,
  'an admin cannot mark jobs sent directly');
reset role;

-- Deleting the lead removes its jobs (cascade, AC14) ----------------------------------------------
delete from public.leads where id = '00000000-0000-0000-0000-0000000000e9';
select is((select count(*)::int from public.alert_jobs
           where lead_id = '00000000-0000-0000-0000-0000000000e9'),
  0, 'deleting a lead deletes its alert jobs');

select * from finish();
rollback;
