-- T007 — submit_enquiry, rate_limit_hit, intake_rate, alert_jobs
-- (AC4, AC6, AC21, AC23, AC24, AC25, AC30, AC31).
-- Runs with `supabase test db`; everything happens inside one transaction that is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(87);

-- Fixtures: two active members, one deactivated -------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'sales@example.com'),
  ('00000000-0000-0000-0000-0000000000d3', 'gone@example.com');

insert into public.members (user_id, email, role, active) values
  ('00000000-0000-0000-0000-0000000000d1', 'admin@example.com', 'admin', true),
  ('00000000-0000-0000-0000-0000000000d2', 'sales@example.com', 'sales', true),
  ('00000000-0000-0000-0000-0000000000d3', 'gone@example.com', 'sales', false);

-- A deactivated admin: never alerted, and reads no alert jobs.
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000d5', 'old-admin@example.com');
insert into public.members (user_id, email, role, active) values
  ('00000000-0000-0000-0000-0000000000d5', 'old-admin@example.com', 'admin', false);

-- No statement may hang (a broken lookup could otherwise loop): fail fast instead.
set local statement_timeout = '15s';

-- A submission as the intake route sends it (snake_case keys, already validated by Zod).
-- It even carries a "channel" key: the function must ignore it (AC31). Values are distinctive
-- (consent version v7, not a default-looking v1) so a hard-coded value cannot pass.
create temporary table t_input as
select jsonb_build_object(
  'name', 'Ana', 'company', 'Acme', 'email', 'Ana@Example.com', 'phone', '+34 600 000 000',
  'company_size', 'micro', 'service', 'web', 'challenge', 'We need a CRM', 'language', 'es',
  'consent_at', '2026-11-27T10:00:00Z', 'consent_version', 'v7', 'channel', 'whatsapp'
) as p;
grant select on t_input to service_role, authenticated, anon;

create temporary table t_result (step text, lead_id uuid, merged boolean, alert_recipients uuid[]);
grant all on t_result to service_role;

-- Shape -----------------------------------------------------------------------------------------
select has_table('public', 'alert_jobs', 'alert_jobs table exists');
select has_table('public', 'intake_rate', 'intake_rate table exists');
select ok((select relrowsecurity from pg_class where oid = 'public.alert_jobs'::regclass),
  'row-level security is enabled on alert_jobs');
select ok((select relrowsecurity from pg_class where oid = 'public.intake_rate'::regclass),
  'row-level security is enabled on intake_rate');
select function_returns('public', 'submit_enquiry', array['jsonb'], 'setof record',
  'submit_enquiry(jsonb) returns a table');
select function_returns('public', 'rate_limit_hit', array['text'], 'boolean',
  'rate_limit_hit(text) returns a boolean');

-- Exact privileges: visitors hold nothing; signed-in users may only read alert jobs (RLS then
-- limits that to admins); nobody but the service role touches the rate-limit table.
select table_privs_are('public', 'alert_jobs', 'anon', array[]::text[],
  'a signed-out visitor holds no privilege on alert_jobs');
select table_privs_are('public', 'alert_jobs', 'authenticated', array['SELECT'],
  'signed-in users may only read alert_jobs');
select table_privs_are('public', 'intake_rate', 'anon', array[]::text[],
  'a signed-out visitor holds no privilege on intake_rate');
select table_privs_are('public', 'intake_rate', 'authenticated', array[]::text[],
  'signed-in users hold no privilege on intake_rate');
select is_empty(
  $$select grantee, table_name, column_name, privilege_type
      from information_schema.column_privileges
     where table_schema = 'public' and table_name in ('alert_jobs', 'intake_rate')
       and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type <> 'SELECT'))$$,
  'no column-level grant beyond reading for signed-in users on alert_jobs or intake_rate');
select function_privs_are('public', 'submit_enquiry', array['jsonb'], 'anon', array[]::text[],
  'a signed-out visitor cannot execute submit_enquiry');
select function_privs_are('public', 'submit_enquiry', array['jsonb'], 'authenticated',
  array[]::text[], 'signed-in users cannot execute submit_enquiry');
select function_privs_are('public', 'submit_enquiry', array['jsonb'], 'service_role',
  array['EXECUTE'], 'the service role (intake route) executes submit_enquiry');
select function_privs_are('public', 'rate_limit_hit', array['text'], 'anon', array[]::text[],
  'a signed-out visitor cannot execute rate_limit_hit');
select function_privs_are('public', 'rate_limit_hit', array['text'], 'authenticated',
  array[]::text[], 'signed-in users cannot execute rate_limit_hit');
select function_privs_are('public', 'rate_limit_hit', array['text'], 'service_role',
  array['EXECUTE'], 'the service role (intake route) executes rate_limit_hit');

-- Exact columns that may be empty; every other column is required.
select set_eq(
  $$select column_name::text from information_schema.columns
     where table_schema = 'public' and table_name = 'alert_jobs' and is_nullable = 'YES'$$,
  array['first_attempt_at', 'last_error_code'],
  'on alert_jobs only first_attempt_at and last_error_code may be empty');
select is_empty(
  $$select column_name from information_schema.columns
     where table_schema = 'public' and table_name = 'intake_rate' and is_nullable = 'YES'$$,
  'every intake_rate column is required');

-- The functions run as their owner with an empty search_path (no object can be swapped in).
select ok(
  (select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
     from pg_proc p
    where p.oid in ('public.submit_enquiry(jsonb)'::regprocedure,
                    'public.rate_limit_hit(text)'::regprocedure)),
  'submit_enquiry and rate_limit_hit are security definer with an empty search_path');

-- Only the service role may call the intake functions ----------------------------------------------
set local role anon;
select throws_ok($$select * from public.submit_enquiry((select p from t_input))$$, '42501', null,
  'a signed-out visitor cannot call submit_enquiry');
select throws_ok($$select public.rate_limit_hit('k')$$, '42501', null,
  'a signed-out visitor cannot call rate_limit_hit');
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select throws_ok($$select * from public.submit_enquiry((select p from t_input))$$, '42501', null,
  'even an active admin cannot call submit_enquiry');
select throws_ok($$select public.rate_limit_hit('k')$$, '42501', null,
  'even an active admin cannot call rate_limit_hit');
reset role;

-- New lead (AC1 groundwork, AC21 recipients, AC30 consent, AC31 channel) --------------------------
set local role service_role;
insert into t_result select 'first', * from public.submit_enquiry((select p from t_input));
reset role;

select is((select merged from t_result where step = 'first'), false,
  'a first submission creates a new lead');
select is(
  (select row(l.email_normalized, l.name, l.company, l.phone, l.company_size, l.service,
              l.language, l.status, l.owner_id)::text
     from public.leads l join t_result r on r.lead_id = l.id where r.step = 'first'),
  row('ana@example.com', 'Ana', 'Acme', '+34 600 000 000', 'micro', 'web', 'es', 'new',
      null::uuid)::text,
  'the lead stores the sent fields, the normalised email, status new and no owner');
select is(
  (select row(l.consent_at, l.consent_version)::text
     from public.leads l join t_result r on r.lead_id = l.id where r.step = 'first'),
  row('2026-11-27T10:00:00Z'::timestamptz, 'v7')::text,
  'the lead stores when consent was given and which wording version (AC30)');
select is(
  (select row(e.channel, e.challenge, e.consent_at, e.consent_version)::text
     from public.enquiries e join t_result r on r.lead_id = e.lead_id where r.step = 'first'),
  row('website', 'We need a CRM', '2026-11-27T10:00:00Z'::timestamptz, 'v7')::text,
  'the enquiry stores the message and consent, with channel website despite the sent key (AC31)');
select is(
  (select array(select unnest(alert_recipients) order by 1) from t_result where step = 'first'),
  array['00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d2']::uuid[],
  'a new lead alerts every active member, not the deactivated one (AC21)');
select is(
  (select count(*)::int from public.alert_jobs j join t_result r on r.lead_id = j.lead_id
    where r.step = 'first' and j.kind = 'new_lead' and j.status = 'pending' and j.attempts = 0
      and j.first_attempt_at is null and j.next_attempt_at <= now()),
  2, 'one pending new_lead alert job per recipient, due now, in the same transaction');

-- Repeat on an unassigned open lead, odd-cased email with spaces (AC6, AC25) ----------------------
-- now() is fixed for the whole test transaction, so back-date the lead first: only then can the
-- test see last_enquiry_at move.
update public.leads set created_at = now() - interval '1 day', last_enquiry_at = now() - interval '1 day'
  where id = (select lead_id from t_result where step = 'first');

-- Snapshot the whole lead: a merge may change last_enquiry_at and nothing else.
create temporary table t_lead_before as
  select to_jsonb(l) - 'last_enquiry_at' as j from public.leads l
   where l.id = (select lead_id from t_result where step = 'first');

-- Every contact field differs from the first enquiry, so overwriting any of them would show.
set local role service_role;
insert into t_result select 'repeat-unassigned', * from public.submit_enquiry(
  (select p || jsonb_build_object(
     'email', '  ANA@example.COM ', 'challenge', 'Second message', 'name', 'Ana B',
     'company', 'Other Co', 'phone', '+1 555 0100', 'company_size', 'grande', 'service', 'ia',
     'language', 'en', 'consent_at', '2026-11-27T11:00:00Z', 'consent_version', 'v8',
     'channel', 'telegram') from t_input));
reset role;

select ok(
  (select merged and lead_id = (select lead_id from t_result where step = 'first')
     from t_result where step = 'repeat-unassigned'),
  'the same email in another case and with spaces merges into the open lead (AC6, AC25)');
select is((select count(*)::int from public.leads where email_normalized = 'ana@example.com'), 1,
  'no second lead was created');
select is(
  (select array_agg(e.challenge || '/' || e.channel order by e.challenge)
     from public.enquiries e where e.lead_id = (select lead_id from t_result where step = 'first')),
  array['Second message/website', 'We need a CRM/website'],
  'the lead now holds both messages, each marked website (AC6, AC31)');
select is(
  (select row(l.name, l.company, l.phone, l.company_size, l.service, l.language, l.consent_at,
              l.consent_version)::text
     from public.leads l where l.id = (select lead_id from t_result where step = 'first')),
  row('Ana', 'Acme', '+34 600 000 000', 'micro', 'web', 'es',
      '2026-11-27T10:00:00Z'::timestamptz, 'v7')::text,
  'the lead keeps every contact and consent field of the first enquiry (decision #1)');
select is(
  (select to_jsonb(l) - 'last_enquiry_at' from public.leads l
    where l.id = (select lead_id from t_result where step = 'first')),
  (select j from t_lead_before),
  'apart from last_enquiry_at, the merged lead is exactly as it was');
select is(
  (select row(e.name, e.company, e.phone, e.company_size, e.service, e.language, e.consent_at,
              e.consent_version)::text
     from public.enquiries e where e.challenge = 'Second message'),
  row('Ana B', 'Other Co', '+1 555 0100', 'grande', 'ia', 'en',
      '2026-11-27T11:00:00Z'::timestamptz, 'v8')::text,
  'the repeat enquiry keeps its own fields and its own consent (AC30)');
select is(
  (select row(last_enquiry_at = now(), created_at = now() - interval '1 day')::text
     from public.leads where id = (select lead_id from t_result where step = 'first')),
  row(true, true)::text,
  'the repeat moves last_enquiry_at to now and leaves created_at alone');
select is(
  (select cardinality(alert_recipients) from t_result where step = 'repeat-unassigned'), 2,
  'a repeat on an unassigned lead still alerts every active member');
select is(
  (select count(*)::int from public.alert_jobs where kind = 'repeat_enquiry'), 2,
  'the repeat creates repeat_enquiry jobs');

-- Repeat on an owned lead: only the owner (AC23) -------------------------------------------------
update public.leads set owner_id = '00000000-0000-0000-0000-0000000000d2'
  where id = (select lead_id from t_result where step = 'first');

set local role service_role;
insert into t_result select 'repeat-owned', * from public.submit_enquiry(
  (select p || jsonb_build_object('challenge', 'Third message') from t_input));
reset role;

select is((select alert_recipients from t_result where step = 'repeat-owned'),
  array['00000000-0000-0000-0000-0000000000d2']::uuid[],
  'a repeat on an owned lead alerts only the owner (AC23)');
select is(
  (select count(*)::int from public.alert_jobs where kind = 'repeat_enquiry'), 3,
  'exactly one more job, for the owner');
select is(
  (select owner_id from public.leads where id = (select lead_id from t_result where step = 'first')),
  '00000000-0000-0000-0000-0000000000d2'::uuid,
  'a repeat keeps the lead''s owner (the assignment is not lost)');

-- Owner later deactivated: nobody would hear about it, so every active member is alerted ---------
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000d4', 'temp@example.com');
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-0000000000d4', 'temp@example.com', 'sales');
update public.leads set owner_id = '00000000-0000-0000-0000-0000000000d4'
  where id = (select lead_id from t_result where step = 'first');
update public.members set active = false where user_id = '00000000-0000-0000-0000-0000000000d4';

set local role service_role;
insert into t_result select 'repeat-inactive-owner', * from public.submit_enquiry(
  (select p || jsonb_build_object('challenge', 'Fourth message') from t_input));
reset role;

select is(
  (select array(select unnest(alert_recipients) order by 1)
     from t_result where step = 'repeat-inactive-owner'),
  array['00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d2']::uuid[],
  'a repeat on a lead whose owner is deactivated alerts every active member');

-- Open means every status but disqualified: a contacted or qualified lead still merges (AC6) -----
update public.leads set status = 'contacted'
  where id = (select lead_id from t_result where step = 'first');
set local role service_role;
insert into t_result select 'repeat-contacted', * from public.submit_enquiry(
  (select p || jsonb_build_object('challenge', 'Fifth message') from t_input));
reset role;
select ok(
  (select merged and lead_id = (select lead_id from t_result where step = 'first')
     from t_result where step = 'repeat-contacted'),
  'a repeat on a contacted lead merges into it');

update public.leads set status = 'qualified'
  where id = (select lead_id from t_result where step = 'first');
set local role service_role;
insert into t_result select 'repeat-qualified', * from public.submit_enquiry(
  (select p || jsonb_build_object('challenge', 'Sixth message') from t_input));
reset role;
select ok(
  (select merged and lead_id = (select lead_id from t_result where step = 'first')
     from t_result where step = 'repeat-qualified'),
  'a repeat on a qualified lead merges into it');
select is(
  (select status from public.leads where id = (select lead_id from t_result where step = 'first')),
  'qualified', 'merging does not change the lead''s status');

-- Disqualified lead is closed: a new lead is created (AC24) ---------------------------------------
update public.leads set status = 'disqualified'
  where id = (select lead_id from t_result where step = 'first');

set local role service_role;
insert into t_result select 'after-disqualified', * from public.submit_enquiry(
  (select p || jsonb_build_object('challenge', 'Back again', 'consent_version', 'v9') from t_input));
reset role;

select ok(
  (select not merged and lead_id <> (select lead_id from t_result where step = 'first')
     from t_result where step = 'after-disqualified'),
  'after the only lead was disqualified, the same email creates a new lead (AC24)');
select is((select status from public.leads
            where id = (select lead_id from t_result where step = 'after-disqualified')),
  'new', 'the new lead starts as new and unassigned');
select is(
  (select l.consent_version || '/' || e.consent_version
     from public.leads l join public.enquiries e on e.lead_id = l.id
    where l.id = (select lead_id from t_result where step = 'after-disqualified')),
  'v9/v9', 'a new lead and its enquiry store the wording version that was sent (AC30)');
select is(
  (select count(*)::int from public.enquiries
    where lead_id = (select lead_id from t_result where step = 'after-disqualified')), 1,
  'the new lead starts with just its own enquiry');

-- Optional fields missing or sent empty are stored as null, not as blank strings ----------------
set local role service_role;
insert into t_result select 'optional-empty', * from public.submit_enquiry(
  (select (p - 'phone') || jsonb_build_object('email', 'bob@example.com', 'company_size', '',
                                              'service', '') from t_input));
reset role;
select is(
  (select row(phone, company_size, service)::text from public.leads
    where id = (select lead_id from t_result where step = 'optional-empty')),
  row(null::text, null::text, null::text)::text,
  'missing or empty optional fields are stored as null');
select is(
  (select row(phone, company_size, service)::text from public.enquiries
    where lead_id = (select lead_id from t_result where step = 'optional-empty')),
  row(null::text, null::text, null::text)::text,
  'the enquiry stores missing or empty optional fields as null too');

-- A repeat does not fill in what the first enquiry left empty (decision #1: kept as sent).
truncate t_lead_before;
insert into t_lead_before
  select to_jsonb(l) - 'last_enquiry_at' from public.leads l
   where l.id = (select lead_id from t_result where step = 'optional-empty');
set local role service_role;
insert into t_result select 'repeat-fills-empty', * from public.submit_enquiry(
  (select p || jsonb_build_object('email', 'bob@example.com', 'phone', '+34 611 222 333',
                                  'company_size', 'mediana', 'service', 'apps') from t_input));
reset role;
select is(
  (select to_jsonb(l) - 'last_enquiry_at' from public.leads l
    where l.id = (select lead_id from t_result where step = 'optional-empty')),
  (select j from t_lead_before),
  'a repeat with a phone, size and service leaves the lead''s empty fields empty');
select is(
  (select row(merged, lead_id = (select lead_id from t_result where step = 'optional-empty'))::text
     from t_result where step = 'repeat-fills-empty'),
  row(true, true)::text, 'that repeat merged into the same lead');
set local role service_role;
insert into t_result select 'optional-blank-phone', * from public.submit_enquiry(
  (select p || jsonb_build_object('email', 'dan@example.com', 'phone', '') from t_input));
reset role;
select is(
  (select row(l.phone, e.phone)::text
     from public.leads l join public.enquiries e on e.lead_id = l.id
    where l.id = (select lead_id from t_result where step = 'optional-blank-phone')),
  row(null::text, null::text)::text,
  'a phone sent as an empty string is stored as null on the lead and the enquiry');

-- Bad input is refused by the table checks, and nothing is half-written ------------------------
set local role service_role;
select throws_ok(
  $$select * from public.submit_enquiry(
      (select p || jsonb_build_object('email', 'carl@example.com', 'language', 'fr') from t_input))$$,
  '23514', 'INTAKE_REJECTED', 'an invalid value is refused by the database too');
reset role;
select is((select count(*)::int from public.leads where email_normalized = 'carl@example.com'), 0,
  'a refused submission leaves no lead behind');

-- A refused submission's error carries its code but none of the sent personal data (§0, AC18):
-- Postgres would otherwise quote the failing row (email, name, phone) in the message and detail.
create function pg_temp.intake_error(p jsonb) returns text language plpgsql as $f$
declare
  v_state text; v_message text; v_detail text; v_hint text;
begin
  perform * from public.submit_enquiry(p);
  return 'no error';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_message = message_text,
                          v_detail = pg_exception_detail, v_hint = pg_exception_hint;
  return v_state || '|' || v_message || '|' || coalesce(v_detail, '') || '|' || coalesce(v_hint, '');
end;
$f$;
grant execute on function pg_temp.intake_error(jsonb) to service_role;

set local role service_role;
select is(
  pg_temp.intake_error((select p || jsonb_build_object('email', 'secret.person@example.com',
                                                       'name', '', 'phone', '+34 699 111 222')
                          from t_input)),
  '23514|INTAKE_REJECTED||',
  'a check failure returns its code and a generic message, with no row data in it');
select is(
  pg_temp.intake_error((select p || jsonb_build_object('email', 'secret.person@example.com',
                                                       'consent_at', 'secret-not-a-date')
                          from t_input)),
  '22007|INTAKE_REJECTED||',
  'a bad value returns its code and a generic message, never the value itself');
select is(
  pg_temp.intake_error((select p - 'email' from t_input)),
  '23502|INTAKE_REJECTED||',
  'a missing email returns its code and a generic message');
reset role;

-- Rate limit: 5 per source per 10 minutes (AC4) --------------------------------------------------
-- Start from an empty table inside this rolled-back transaction: rows another suite committed on
-- the same local stack (the route integration test) must not change the "whole state" check below.
delete from public.intake_rate;
set local role service_role;
select ok(public.rate_limit_hit('source-a'), 'hit 1 allowed');
select ok(public.rate_limit_hit('source-a'), 'hit 2 allowed');
select ok(public.rate_limit_hit('source-a'), 'hit 3 allowed');
select ok(public.rate_limit_hit('source-a'), 'hit 4 allowed');
select ok(public.rate_limit_hit('source-a'), 'hit 5 allowed');
select ok(not public.rate_limit_hit('source-a'), 'the 6th hit in the window is refused (AC4)');
select ok(not public.rate_limit_hit('source-a'), 'later hits in the same window stay refused');
select ok(public.rate_limit_hit('source-b'), 'another source has its own allowance');
reset role;
-- The whole stored state, not just the answers: refused hits are counted, the window stays put.
select set_eq(
  $$select key_hash, count, window_start = now() from public.intake_rate$$,
  $$values ('source-a', 7, true), ('source-b', 1, true)$$,
  'each source has its own row: source-a counted 7 hits in one window, source-b 1');

-- The window lasts exactly 10 minutes from the first hit, and a new window allows exactly 5 again.
update public.intake_rate set window_start = now() - interval '9 minutes 59 seconds'
  where key_hash = 'source-a';
set local role service_role;
select ok(not public.rate_limit_hit('source-a'), 'one second before 10 minutes, the source is still refused');
reset role;
select is(
  (select row(count, window_start = now() - interval '9 minutes 59 seconds')::text
     from public.intake_rate where key_hash = 'source-a'),
  row(8, true)::text,
  'a refused hit is counted and does not move the window (it does not slide)');

update public.intake_rate set window_start = now() - interval '10 minutes'
  where key_hash = 'source-a';
set local role service_role;
select ok(public.rate_limit_hit('source-a'), 'after exactly 10 minutes a new window starts');
reset role;
select is(
  (select row(count, window_start = now())::text from public.intake_rate where key_hash = 'source-a'),
  row(1, true)::text, 'the new window starts now, with this one hit counted');

-- A source that was quiet much longer than 10 minutes also starts its new window now (not at the
-- old start plus 10 minutes, which would already be over and never refuse it).
set local role service_role;
select ok(public.rate_limit_hit('source-b'), 'source-b hits again within its first window');
reset role;
update public.intake_rate set window_start = now() - interval '1 hour' where key_hash = 'source-b';
set local role service_role;
select ok(public.rate_limit_hit('source-b'), 'after an hour of silence the source may submit');
reset role;
select is(
  (select row(count, window_start = now())::text from public.intake_rate where key_hash = 'source-b'),
  row(1, true)::text, 'after a long silence the new window also starts now, with one hit');
set local role service_role;
select is(
  (select array_agg(public.rate_limit_hit('source-a') order by i) from generate_series(2, 6) as i),
  array[true, true, true, true, false],
  'in the new window hits 2 to 5 are allowed and the 6th is refused again');
reset role;

-- Who reads alert jobs and rate rows ----------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select ok((select count(*) from public.alert_jobs) > 0, 'an active admin reads alert jobs');
select throws_ok($$select count(*) from public.intake_rate$$, '42501', null,
  'not even an admin reads the rate-limit table');

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d2","role":"authenticated"}', true);
select is((select count(*)::int from public.alert_jobs), 0, 'a sales member reads no alert jobs');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d5","role":"authenticated"}', true);
select is((select count(*)::int from public.alert_jobs), 0,
  'a deactivated admin reads no alert jobs');
select throws_ok($$update public.alert_jobs set status = 'sent'$$, '42501', null,
  'nobody signed in writes alert jobs directly');
reset role;

-- Alert job values outside their lists are refused, even for the table owner (jobs exist now).
select throws_ok($$update public.alert_jobs set status = 'queued'$$, '23514', null,
  'an alert job status outside pending/sent/failed is refused');
select throws_ok($$update public.alert_jobs set kind = 'reminder'$$, '23514', null,
  'an alert job kind outside new_lead/repeat_enquiry is refused');
select throws_ok($$update public.alert_jobs set attempts = -1$$, '23514', null,
  'a negative attempt count is refused');
select lives_ok($$update public.alert_jobs set status = 'sent' where kind = 'new_lead'$$,
  'the dispatcher''s own values are accepted');

-- Deleting a lead removes its alert jobs (what delete_lead relies on, AC14).
delete from public.leads where id = (select lead_id from t_result where step = 'after-disqualified');
select is(
  (select count(*)::int from public.alert_jobs
    where lead_id = (select lead_id from t_result where step = 'after-disqualified')),
  0, 'deleting a lead removes its alert jobs');

select * from finish();
rollback;
