-- T006 — leads + enquiries: shape, one open lead per email, channel rule, RLS (AC11, AC12, AC31).
-- Runs with `supabase test db`; everything happens inside one transaction that is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(99);

-- Fixtures (as the table owner: RLS does not apply) ------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000b1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b2', 'sales@example.com'),
  ('00000000-0000-0000-0000-0000000000b3', 'gone@example.com'),
  ('00000000-0000-0000-0000-0000000000b4', 'outsider@example.com');

insert into public.members (user_id, email, role, active) values
  ('00000000-0000-0000-0000-0000000000b1', 'admin@example.com', 'admin', true),
  ('00000000-0000-0000-0000-0000000000b2', 'sales@example.com', 'sales', true),
  ('00000000-0000-0000-0000-0000000000b3', 'gone@example.com', 'sales', false);

insert into public.leads
  (id, email_normalized, name, company, language, consent_at, consent_version, owner_id) values
  ('00000000-0000-0000-0000-00000000c001', 'ana@example.com', 'Ana', 'Acme', 'es', now(), 'v1', null),
  ('00000000-0000-0000-0000-00000000c002', 'bob@example.com', 'Bob', 'Beta', 'en', now(), 'v1',
   '00000000-0000-0000-0000-0000000000b1');

insert into public.enquiries
  (lead_id, channel, name, company, challenge, language, consent_at, consent_version) values
  ('00000000-0000-0000-0000-00000000c001', 'website', 'Ana', 'Acme', 'Need a CRM', 'es', now(), 'v1'),
  ('00000000-0000-0000-0000-00000000c002', 'website', 'Bob', 'Beta', 'Need an app', 'en', now(), 'v1');

-- Shape ------------------------------------------------------------------------------------------
select has_table('public', 'leads', 'leads table exists');
select has_table('public', 'enquiries', 'enquiries table exists');
select ok((select relrowsecurity from pg_class where oid = 'public.leads'::regclass),
  'row-level security is enabled on leads');
select ok((select relrowsecurity from pg_class where oid = 'public.enquiries'::regclass),
  'row-level security is enabled on enquiries');

-- The exact table-level privileges, not one statement at a time: any extra grant (INSERT, UPDATE,
-- DELETE, TRUNCATE, REFERENCES, TRIGGER) to visitors or signed-in users fails here (TRUNCATE skips
-- RLS). Column-level grants are a separate catalog: the is_empty check below covers them.
select table_privs_are('public', 'leads', 'anon', array[]::text[],
  'a signed-out visitor holds no privilege on leads');
select table_privs_are('public', 'enquiries', 'anon', array[]::text[],
  'a signed-out visitor holds no privilege on enquiries');
select table_privs_are('public', 'leads', 'authenticated', array['SELECT'],
  'signed-in users may only read leads (writes go through the lead functions)');
select table_privs_are('public', 'enquiries', 'authenticated', array['SELECT'],
  'signed-in users may only read enquiries');
select is_empty(
  $$select grantee, table_name, column_name, privilege_type
      from information_schema.column_privileges
     where table_schema = 'public' and table_name in ('leads', 'enquiries')
       and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type <> 'SELECT'))$$,
  'no column-level grant beyond reading for signed-in users on leads or enquiries');

-- The exact set of columns that may be empty; every other column is required. A NULL passes
-- every CHECK, and a NULL email would also slip past the one-open-lead index.
select set_eq(
  $$select column_name::text from information_schema.columns
     where table_schema = 'public' and table_name = 'leads' and is_nullable = 'YES'$$,
  array['phone', 'company_size', 'service', 'owner_id'],
  'on leads only phone, company size, service and owner may be empty');
select set_eq(
  $$select column_name::text from information_schema.columns
     where table_schema = 'public' and table_name = 'enquiries' and is_nullable = 'YES'$$,
  array['phone', 'company_size', 'service'],
  'on enquiries only phone, company size and service may be empty');

select is((select status from public.leads where id = '00000000-0000-0000-0000-00000000c001'),
  'new', 'a new lead starts with status new');
select ok(
  (select created_at is not null and last_enquiry_at is not null
     from public.leads where id = '00000000-0000-0000-0000-00000000c001'),
  'a lead records when it was created and when it was last enquired about');
select ok(
  (select submitted_at is not null from public.enquiries
    where lead_id = '00000000-0000-0000-0000-00000000c001'),
  'an enquiry records when it was submitted');

select throws_ok(
  $$update public.leads set status = 'won' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a status outside new/contacted/qualified/disqualified is refused');
select throws_ok(
  $$update public.leads set language = 'fr' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a language other than es or en is refused');
select throws_ok(
  $$update public.leads set company_size = 'huge' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a company size outside the website list is refused');
select throws_ok(
  $$update public.leads set service = 'seo' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a service outside the website list is refused');
select throws_ok(
  $$update public.leads set email_normalized = 'Ana@Example.com'
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a lead email that is not lower-cased is refused');
select throws_ok(
  $$update public.leads set email_normalized = ' ana@example.com'
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a lead email with surrounding space is refused');
select throws_ok(
  $$update public.leads set name = repeat('x', 201) where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a name over 200 characters is refused');
select throws_ok(
  $$update public.leads set phone = repeat('1', 31) where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a phone over 30 characters is refused');
select throws_ok(
  $$update public.leads set owner_id = '00000000-0000-0000-0000-0000000000b4'
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23503', null, 'a lead owner must be a member');
select throws_ok(
  $$update public.enquiries set challenge = repeat('x', 5001)
    where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a challenge over 5,000 characters is refused');
select throws_ok(
  $$insert into public.enquiries
      (lead_id, channel, name, company, challenge, language, consent_at, consent_version)
    values ('00000000-0000-0000-0000-00000000c0ff', 'website', 'X', 'Y', 'Z', 'es', now(), 'v1')$$,
  '23503', null, 'an enquiry must belong to an existing lead');

-- Both sides of each limit: the largest allowed value passes, one more (or empty) is refused.
select lives_ok(
  $$update public.leads set name = repeat('x', 200), phone = repeat('1', 30)
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  'a 200-character name and a 30-character phone are accepted');
select throws_ok(
  $$update public.leads set name = '' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an empty name is refused');
select throws_ok(
  $$update public.leads set email_normalized = '' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an empty lead email is refused');
select throws_ok(
  $$update public.leads set email_normalized = 'ana@example.com '
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a lead email with a trailing space is refused');
select throws_ok(
  $$update public.leads set consent_at = null where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23502', null, 'a lead cannot be stored without the consent time');
select lives_ok(
  $$update public.enquiries set challenge = repeat('x', 5000)
    where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  'a 5,000-character challenge is accepted');
select throws_ok(
  $$update public.enquiries set challenge = '' where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an empty challenge is refused');

-- Each enquiry keeps its own copy of the fields, so each copy has the same checks as the lead.
select throws_ok(
  $$update public.enquiries set language = 'fr' where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an enquiry language other than es or en is refused');
select throws_ok(
  $$update public.enquiries set company_size = 'huge'
    where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an enquiry company size outside the website list is refused');
select throws_ok(
  $$update public.enquiries set service = 'seo' where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an enquiry service outside the website list is refused');
select throws_ok(
  $$update public.enquiries set name = repeat('x', 201)
    where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an enquiry name over 200 characters is refused');
select throws_ok(
  $$update public.enquiries set phone = repeat('1', 31)
    where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an enquiry phone over 30 characters is refused');
select throws_ok(
  $$update public.enquiries set consent_version = ''
    where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an enquiry without a consent wording version is refused');

-- The remaining limits, on both sides and on both tables.
select lives_ok(
  $$update public.leads set company = repeat('c', 200), consent_version = repeat('v', 20)
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  'a 200-character company and a 20-character consent version are accepted on a lead');
select throws_ok(
  $$update public.leads set company = '' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an empty lead company is refused');
select throws_ok(
  $$update public.leads set company = repeat('c', 201) where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a lead company over 200 characters is refused');
select throws_ok(
  $$update public.leads set consent_version = repeat('v', 21)
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a lead consent version over 20 characters is refused');
select throws_ok(
  $$update public.leads set email_normalized = 'a b@example.com'
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a lead email with a space inside is refused');
select throws_ok(
  $$update public.leads set email_normalized = E'a\tb@example.com'
    where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a lead email with a tab inside is refused');
select throws_ok(
  $$update public.leads set consent_version = '' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'a lead without a consent wording version is refused');
select lives_ok(
  $$update public.enquiries
       set name = repeat('n', 200), company = repeat('c', 200), phone = repeat('1', 30),
           consent_version = repeat('v', 20)
     where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  'an enquiry accepts the largest allowed name, company, phone and consent version');
select throws_ok(
  $$update public.enquiries set name = '' where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an empty enquiry name is refused');
select throws_ok(
  $$update public.enquiries set company = '' where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an empty enquiry company is refused');
select throws_ok(
  $$update public.enquiries set company = repeat('c', 201)
    where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an enquiry company over 200 characters is refused');
select throws_ok(
  $$update public.enquiries set consent_version = repeat('v', 21)
    where lead_id = '00000000-0000-0000-0000-00000000c001'$$,
  '23514', null, 'an enquiry consent version over 20 characters is refused');

-- One open lead per email (AC6 / AC24 groundwork) -------------------------------------------------
select throws_ok(
  $$insert into public.leads (email_normalized, name, company, language, consent_at, consent_version)
    values ('ana@example.com', 'Ana 2', 'Acme', 'es', now(), 'v1')$$,
  '23505', null, 'a second open lead for the same email is refused');

update public.leads set status = 'disqualified' where id = '00000000-0000-0000-0000-00000000c001';
select lives_ok(
  $$insert into public.leads
      (id, email_normalized, name, company, language, consent_at, consent_version)
    values ('00000000-0000-0000-0000-00000000c003', 'ana@example.com', 'Ana', 'Acme', 'es', now(), 'v1')$$,
  'a disqualified lead does not block a new lead for the same email');
select throws_ok(
  $$update public.leads set status = 'new' where id = '00000000-0000-0000-0000-00000000c001'$$,
  '23505', null, 'reopening a disqualified lead while another is open for that email is refused');
-- "Open" is every status except disqualified, and the email alone decides (not the company).
select throws_ok(
  $$insert into public.leads (email_normalized, name, company, language, consent_at, consent_version)
    values ('ana@example.com', 'Ana', 'Other Company', 'es', now(), 'v1')$$,
  '23505', null, 'the same email from a different company is still the same open lead');
update public.leads set status = 'contacted' where id = '00000000-0000-0000-0000-00000000c003';
select throws_ok(
  $$insert into public.leads (email_normalized, name, company, language, consent_at, consent_version)
    values ('ana@example.com', 'Ana', 'Acme', 'es', now(), 'v1')$$,
  '23505', null, 'a contacted lead is open and blocks a second lead for its email');
update public.leads set status = 'qualified' where id = '00000000-0000-0000-0000-00000000c003';
select throws_ok(
  $$insert into public.leads (email_normalized, name, company, language, consent_at, consent_version)
    values ('ana@example.com', 'Ana', 'Acme', 'es', now(), 'v1')$$,
  '23505', null, 'a qualified lead is open and blocks a second lead for its email');
update public.leads set status = 'new' where id = '00000000-0000-0000-0000-00000000c003';

-- Channel (AC31): checked even for the table owner, with constraint errors, not RLS errors ------
select throws_ok(
  $$update public.enquiries set channel = null
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23502', null, 'an enquiry cannot be stored without a channel');
select throws_ok(
  $$update public.enquiries set channel = ''
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23514', null, 'an empty channel is refused');
select throws_ok(
  $$update public.enquiries set channel = 'Website'
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23514', null, 'a wrong-case channel is refused');
select throws_ok(
  $$update public.enquiries set channel = ' website'
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23514', null, 'a space-padded channel is refused');
select throws_ok(
  $$update public.enquiries set channel = 'website '
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23514', null, 'a channel with a trailing space is refused');
select throws_ok(
  $$update public.enquiries set channel = 'websiteX'
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23514', null, 'a channel that only starts with website is refused');
select throws_ok(
  $$update public.enquiries set channel = 'foo'
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23514', null, 'an unknown channel is refused');
select throws_ok(
  $$update public.enquiries set channel = 'whatsapp'
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23514', null, 'a planned but not yet built channel (whatsapp) is refused');
select throws_ok(
  $$update public.enquiries set channel = 'telegram'
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '23514', null, 'a planned but not yet built channel (telegram) is refused');
select throws_ok(
  $$insert into public.enquiries
      (lead_id, name, company, challenge, language, consent_at, consent_version)
    values ('00000000-0000-0000-0000-00000000c002', 'Bob', 'Beta', 'Again', 'en', now(), 'v1')$$,
  '23502', null, 'an enquiry inserted without naming a channel is refused (no default)');

-- Active sales member (AC12: sees all leads; AC11: cannot write them directly) -----------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);

select is((select count(*)::int from public.leads), 3,
  'an active sales member reads every lead, including others''');
select is((select count(*)::int from public.enquiries), 2,
  'an active sales member reads every enquiry');
select throws_ok(
  $$update public.leads set owner_id = '00000000-0000-0000-0000-0000000000b2'
    where id = '00000000-0000-0000-0000-00000000c002'$$,
  '42501', null, 'a sales member cannot take another member''s lead by writing the table');
select throws_ok(
  $$update public.leads set status = 'qualified' where id = '00000000-0000-0000-0000-00000000c003'$$,
  '42501', null, 'a sales member cannot change a status by writing the table');
select throws_ok(
  $$insert into public.leads (email_normalized, name, company, language, consent_at, consent_version)
    values ('eve@example.com', 'Eve', 'Evil', 'en', now(), 'v1')$$,
  '42501', null, 'a sales member cannot insert a lead directly');
select throws_ok($$delete from public.leads$$, '42501', null,
  'a sales member cannot delete leads directly');
select throws_ok(
  $$update public.enquiries set challenge = 'edited'
    where lead_id = '00000000-0000-0000-0000-00000000c002'$$,
  '42501', null, 'a sales member cannot edit what an enquirer sent');
select throws_ok(
  $$insert into public.enquiries
      (lead_id, channel, name, company, challenge, language, consent_at, consent_version)
    values ('00000000-0000-0000-0000-00000000c002', 'website', 'Bob', 'Beta', 'Fake', 'en', now(), 'v1')$$,
  '42501', null, 'a sales member cannot add an enquiry directly');
select throws_ok($$truncate public.leads cascade$$, '42501', null,
  'a sales member cannot empty the leads table (TRUNCATE skips row-level security)');

-- Active admin: reads all, still no direct writes (changes go through T008 functions) ----------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);

select is((select count(*)::int from public.leads), 3, 'an active admin reads every lead');
select throws_ok(
  $$update public.leads set status = 'qualified' where id = '00000000-0000-0000-0000-00000000c002'$$,
  '42501', null, 'even an admin cannot write leads directly');
select throws_ok($$delete from public.enquiries$$, '42501', null,
  'even an admin cannot delete enquiries directly');

-- Deactivated member and signed-in non-member read nothing --------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b3","role":"authenticated"}', true);
select is((select count(*)::int from public.leads), 0, 'a deactivated member reads no leads');
select is((select count(*)::int from public.enquiries), 0,
  'a deactivated member reads no enquiries');

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b4","role":"authenticated"}', true);
select is((select count(*)::int from public.leads), 0,
  'a signed-in user without a member row reads no leads');

-- Signed out (anon) ---------------------------------------------------------------------------------
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok($$select count(*) from public.leads$$, '42501', null,
  'a signed-out visitor cannot read leads');
select throws_ok($$select count(*) from public.enquiries$$, '42501', null,
  'a signed-out visitor cannot read enquiries');
select throws_ok(
  $$insert into public.leads (email_normalized, name, company, language, consent_at, consent_version)
    values ('eve@example.com', 'Eve', 'Evil', 'en', now(), 'v1')$$,
  '42501', null, 'a signed-out visitor cannot insert a lead directly');
select throws_ok(
  $$update public.leads set status = 'qualified'$$,
  '42501', null, 'a signed-out visitor cannot update leads');
select throws_ok($$delete from public.leads$$, '42501', null,
  'a signed-out visitor cannot delete leads');
select throws_ok(
  $$insert into public.enquiries
      (lead_id, channel, name, company, challenge, language, consent_at, consent_version)
    values ('00000000-0000-0000-0000-00000000c002', 'website', 'Bob', 'Beta', 'Fake', 'en', now(), 'v1')$$,
  '42501', null, 'a signed-out visitor cannot add an enquiry directly');
select throws_ok($$update public.enquiries set challenge = 'edited'$$, '42501', null,
  'a signed-out visitor cannot edit enquiries');
select throws_ok($$delete from public.enquiries$$, '42501', null,
  'a signed-out visitor cannot delete enquiries');
select throws_ok($$truncate public.enquiries$$, '42501', null,
  'a signed-out visitor cannot empty the enquiries table');

-- Rows are unchanged after every refused write -------------------------------------------------
reset role;
select is(
  (select status || '/' || coalesce(owner_id::text, 'none') from public.leads
    where id = '00000000-0000-0000-0000-00000000c002'),
  'new/00000000-0000-0000-0000-0000000000b1',
  'the other member''s lead is unchanged after the refused writes');
select is((select count(*)::int from public.leads), 3, 'no lead was added or removed');
select is(
  (select challenge from public.enquiries where lead_id = '00000000-0000-0000-0000-00000000c002'),
  'Need an app', 'the enquiry text is unchanged');

-- Every value the website can send is accepted (a typo in the allowed lists would break intake).
select lives_ok(
  $$insert into public.enquiries
      (lead_id, channel, name, company, company_size, service, challenge, language,
       consent_at, consent_version)
    select '00000000-0000-0000-0000-00000000c002', 'website', 'Bob', 'Beta', s.size, v.service,
           'Hi', 'en', now(), 'v1'
      from unnest(array['micro', 'pequena', 'mediana', 'grande']) as s(size)
      cross join unnest(array['gestion', 'web', 'apps', 'ia', 'automatizacion']) as v(service)$$,
  'every company size and every service from the website form is accepted');
select is(
  (select count(distinct (company_size, service))::int from public.enquiries
    where lead_id = '00000000-0000-0000-0000-00000000c002' and company_size is not null),
  20, 'all 20 size-and-service combinations were really stored on enquiries');
select lives_ok(
  $$insert into public.leads
      (email_normalized, name, company, company_size, service, language, consent_at, consent_version)
    select 'combo-' || s.size || '-' || v.service || '@example.com', 'X', 'Y', s.size, v.service,
           l.lang, now(), 'v1'
      from unnest(array['micro', 'pequena', 'mediana', 'grande']) as s(size)
      cross join unnest(array['gestion', 'web', 'apps', 'ia', 'automatizacion']) as v(service)
      cross join unnest(array['es', 'en']) as l(lang)
     where (l.lang = 'es') = (v.service in ('gestion', 'apps', 'automatizacion'))$$,
  'a lead accepts every company size, service and language from the website form');
select is(
  (select count(distinct (company_size, service, language))::int from public.leads
    where email_normalized like 'combo-%'),
  20, 'all 20 size-and-service combinations were really inserted, in both languages');

-- Removing a member's sign-in account keeps their leads, unassigned (AC15).
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000b5', 'leaver@example.com');
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-0000000000b5', 'leaver@example.com', 'sales');
update public.leads set owner_id = '00000000-0000-0000-0000-0000000000b5'
  where id = '00000000-0000-0000-0000-00000000c003';
delete from auth.users where id = '00000000-0000-0000-0000-0000000000b5';
select is(
  (select coalesce(owner_id::text, 'unassigned') from public.leads
    where id = '00000000-0000-0000-0000-00000000c003'),
  'unassigned', 'a lead whose owner''s account is removed stays, unassigned');

-- Deleting a lead removes its enquiries with it (what delete_lead relies on, AC14).
delete from public.leads where id = '00000000-0000-0000-0000-00000000c002';
select is(
  (select count(*)::int from public.enquiries where lead_id = '00000000-0000-0000-0000-00000000c002'),
  0, 'deleting a lead removes its enquiries');

select * from finish();
rollback;
