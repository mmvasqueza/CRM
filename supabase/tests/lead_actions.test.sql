-- T008 — claim_lead, set_lead_status, assign_lead, delete_lead, set_member_role, set_member_active
-- (AC10, AC11, AC13, AC14, AC26, AC27).
-- Runs with `supabase test db`; everything happens inside one transaction that is rolled back.
-- The real two-session race (AC26) is in lead_claim_race.test.sql; here the claim is shown
-- one call after the other: the second claimer loses with ALREADY_TAKEN.
begin;
create extension if not exists pgtap with schema extensions;

select plan(103);

set local statement_timeout = '15s';

-- Fixtures --------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000e2', 'sales1@example.com'),
  ('00000000-0000-0000-0000-0000000000e3', 'sales2@example.com'),
  ('00000000-0000-0000-0000-0000000000e4', 'gone@example.com'),
  ('00000000-0000-0000-0000-0000000000e5', 'outsider@example.com'),
  ('00000000-0000-0000-0000-0000000000e6', 'old-admin@example.com');

insert into public.members (user_id, email, role, active) values
  ('00000000-0000-0000-0000-0000000000e1', 'admin@example.com', 'admin', true),
  ('00000000-0000-0000-0000-0000000000e2', 'sales1@example.com', 'sales', true),
  ('00000000-0000-0000-0000-0000000000e3', 'sales2@example.com', 'sales', true),
  ('00000000-0000-0000-0000-0000000000e4', 'gone@example.com', 'sales', false),
  ('00000000-0000-0000-0000-0000000000e6', 'old-admin@example.com', 'admin', false);

insert into public.leads (id, email_normalized, name, company, language, consent_at, consent_version)
values
  ('00000000-0000-0000-0000-00000000f001', 'one@example.com', 'One', 'A', 'es', now(), 'v1'),
  ('00000000-0000-0000-0000-00000000f002', 'two@example.com', 'Two', 'B', 'es', now(), 'v1'),
  ('00000000-0000-0000-0000-00000000f003', 'three@example.com', 'Three', 'C', 'en', now(), 'v1');

insert into public.enquiries
  (lead_id, channel, name, company, challenge, language, consent_at, consent_version)
values ('00000000-0000-0000-0000-00000000f003', 'website', 'Three', 'C', 'Hi', 'en', now(), 'v1');

-- Whole-row snapshots, read as the table owner: a refused action must leave everything as it was.
create temporary table t_snap (k text primary key, j jsonb);
create function pg_temp.lead_j(p_id uuid) returns jsonb language sql security definer as
  $f$ select to_jsonb(l) from public.leads l where l.id = p_id $f$;
create function pg_temp.members_j() returns jsonb language sql security definer as
  $f$ select jsonb_agg(to_jsonb(m) order by m.user_id) from public.members m $f$;
grant execute on function pg_temp.lead_j(uuid), pg_temp.members_j() to authenticated;
grant all on t_snap to authenticated;

-- Whole-state check for successful actions: pg_temp.take() records every lead and member;
-- pg_temp.expect(...) is that record with only the intended change applied ('null' = row gone).
-- Comparing pg_temp.state() with it proves the action changed that and nothing else.
create function pg_temp.state() returns jsonb language sql security definer as $f$
  select jsonb_build_object(
    'leads', coalesce((select jsonb_object_agg(l.id, to_jsonb(l)) from public.leads l), '{}'),
    'members', coalesce((select jsonb_object_agg(m.user_id, to_jsonb(m)) from public.members m), '{}'))
$f$;
create function pg_temp.take() returns void language sql security definer as $f$
  delete from t_snap where k = 'state';
  insert into t_snap values ('state', pg_temp.state());
$f$;
create function pg_temp.expect(p_lead uuid, p_lead_patch jsonb, p_member uuid, p_member_patch jsonb)
returns jsonb language plpgsql security definer as $f$
declare
  s jsonb := (select j from t_snap where k = 'state');
begin
  if p_lead is not null and p_lead_patch = 'null'::jsonb then
    s := s #- array['leads', p_lead::text];
  elsif p_lead is not null then
    s := jsonb_set(s, array['leads', p_lead::text], (s -> 'leads' -> p_lead::text) || p_lead_patch);
  end if;
  if p_member is not null then
    s := jsonb_set(s, array['members', p_member::text],
                   (s -> 'members' -> p_member::text) || p_member_patch);
  end if;
  return s;
end;
$f$;
-- Tries one status change as the current caller (security invoker) and returns the error code,
-- or OK. Used to try all four statuses where one value could hide a value-specific bypass.
create function pg_temp.status_try(p_lead uuid, p_status text) returns text language plpgsql as $f$
begin
  perform public.set_lead_status(p_lead, p_status);
  return 'OK';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$f$;
grant execute on function pg_temp.state(), pg_temp.take(),
  pg_temp.expect(uuid, jsonb, uuid, jsonb), pg_temp.status_try(uuid, text) to authenticated;

-- Shape and exactly who may call what ------------------------------------------------------------
select has_function('public', 'claim_lead', array['uuid'], 'claim_lead(uuid) exists');
select has_function('public', 'set_lead_status', array['uuid', 'text'], 'set_lead_status exists');
select has_function('public', 'assign_lead', array['uuid', 'uuid'], 'assign_lead exists');
select has_function('public', 'delete_lead', array['uuid'], 'delete_lead exists');
select has_function('public', 'set_member_role', array['uuid', 'text'], 'set_member_role exists');
select has_function('public', 'set_member_active', array['uuid', 'boolean'],
  'set_member_active exists');

select function_privs_are('public', 'claim_lead', array['uuid'], 'anon', array[]::text[],
  'a signed-out visitor cannot execute claim_lead');
select function_privs_are('public', 'claim_lead', array['uuid'], 'authenticated', array['EXECUTE'],
  'signed-in users execute claim_lead (the function checks who they are)');
select function_privs_are('public', 'set_lead_status', array['uuid', 'text'], 'anon',
  array[]::text[], 'a signed-out visitor cannot execute set_lead_status');
select function_privs_are('public', 'set_lead_status', array['uuid', 'text'], 'authenticated',
  array['EXECUTE'], 'signed-in users execute set_lead_status');
select function_privs_are('public', 'assign_lead', array['uuid', 'uuid'], 'anon', array[]::text[],
  'a signed-out visitor cannot execute assign_lead');
select function_privs_are('public', 'assign_lead', array['uuid', 'uuid'], 'authenticated',
  array['EXECUTE'], 'signed-in users execute assign_lead');
select function_privs_are('public', 'delete_lead', array['uuid'], 'anon', array[]::text[],
  'a signed-out visitor cannot execute delete_lead');
select function_privs_are('public', 'delete_lead', array['uuid'], 'authenticated',
  array['EXECUTE'], 'signed-in users execute delete_lead');
select function_privs_are('public', 'set_member_role', array['uuid', 'text'], 'anon',
  array[]::text[], 'a signed-out visitor cannot execute set_member_role');
select function_privs_are('public', 'set_member_role', array['uuid', 'text'], 'authenticated',
  array['EXECUTE'], 'signed-in users execute set_member_role');
select function_privs_are('public', 'set_member_active', array['uuid', 'boolean'], 'anon',
  array[]::text[], 'a signed-out visitor cannot execute set_member_active');
select function_privs_are('public', 'set_member_active', array['uuid', 'boolean'], 'authenticated',
  array['EXECUTE'], 'signed-in users execute set_member_active');
select function_privs_are('public', 'require_active_member', array[]::text[], 'anon',
  array[]::text[], 'the internal member guard is not callable by visitors');
select function_privs_are('public', 'require_active_member', array[]::text[], 'authenticated',
  array[]::text[], 'the internal member guard is not callable by signed-in users');
select function_privs_are('public', 'require_active_admin', array[]::text[], 'anon',
  array[]::text[], 'the internal admin guard is not callable by visitors');
select function_privs_are('public', 'require_active_admin', array[]::text[], 'authenticated',
  array[]::text[], 'the internal admin guard is not callable by signed-in users');
select ok(
  (select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) and count(*) = 8
     from pg_proc p
    where p.oid in ('public.claim_lead(uuid)'::regprocedure,
                    'public.set_lead_status(uuid, text)'::regprocedure,
                    'public.assign_lead(uuid, uuid)'::regprocedure,
                    'public.delete_lead(uuid)'::regprocedure,
                    'public.set_member_role(uuid, text)'::regprocedure,
                    'public.set_member_active(uuid, boolean)'::regprocedure,
                    'public.require_active_member()'::regprocedure,
                    'public.require_active_admin()'::regprocedure)),
  'all eight functions are security definer with an empty search_path');

insert into t_snap values ('f001', pg_temp.lead_j('00000000-0000-0000-0000-00000000f001')),
                          ('members', pg_temp.members_j());

-- Signed out --------------------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f001')$$,
  '42501', null, 'a signed-out visitor cannot call claim_lead');
select throws_ok($$select public.delete_lead('00000000-0000-0000-0000-00000000f001')$$,
  '42501', null, 'a signed-out visitor cannot call delete_lead');
select throws_ok($$select public.set_member_active('00000000-0000-0000-0000-0000000000e2', false)$$,
  '42501', null, 'a signed-out visitor cannot call set_member_active');
reset role;

set local role authenticated;

-- Signed in but not an active member / not an active admin: refused, nothing changes ------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e4","role":"authenticated"}', true);
select throws_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f001')$$,
  'P0001', 'FORBIDDEN', 'a deactivated member cannot claim');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e5","role":"authenticated"}', true);
select throws_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f001')$$,
  'P0001', 'FORBIDDEN', 'a signed-in non-member cannot claim');
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f001')$$,
  'P0001', 'FORBIDDEN', 'a session without a user id cannot claim');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e6","role":"authenticated"}', true);
select throws_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000f001',
                              '00000000-0000-0000-0000-0000000000e2')$$,
  'P0001', 'FORBIDDEN', 'a deactivated admin cannot assign');
select throws_ok($$select public.delete_lead('00000000-0000-0000-0000-00000000f001')$$,
  'P0001', 'FORBIDDEN', 'a deactivated admin cannot delete');
select throws_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e2', 'admin')$$,
  'P0001', 'FORBIDDEN', 'a deactivated admin cannot change roles');
select is(pg_temp.lead_j('00000000-0000-0000-0000-00000000f001'),
  (select j from t_snap where k = 'f001'), 'after every refusal the lead is exactly as it was');

-- Claim (AC10, AC26) -------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
select pg_temp.take();
select lives_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f001')$$,
  'a sales member claims an unassigned lead');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f001',
                 '{"owner_id":"00000000-0000-0000-0000-0000000000e2"}', null, null),
  'the claimer becomes the owner and nothing else changes anywhere (AC10)');
select throws_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f001')$$,
  'P0001', 'ALREADY_TAKEN', 'claiming a lead one already owns says it is taken');

delete from t_snap where k = 'f001';
insert into t_snap values ('f001', pg_temp.lead_j('00000000-0000-0000-0000-00000000f001'));
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e3","role":"authenticated"}', true);
select throws_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f001')$$,
  'P0001', 'ALREADY_TAKEN', 'the second claimer is told the lead was already taken (AC26)');
select throws_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000ffff')$$,
  'P0001', 'NOT_FOUND', 'claiming a lead that does not exist says so');

-- A sales member on someone else's lead (AC11) ---------------------------------------------------
select is(
  array(select pg_temp.status_try('00000000-0000-0000-0000-00000000f001', s)
        from unnest(array['new', 'contacted', 'qualified', 'disqualified']) s),
  array_fill('P0001 FORBIDDEN'::text, array[4]),
  'a sales member cannot set any status on another member''s lead (AC11)');
select is(
  array(select pg_temp.status_try('00000000-0000-0000-0000-00000000f002', s)
        from unnest(array['new', 'contacted', 'qualified', 'disqualified']) s),
  array_fill('P0001 FORBIDDEN'::text, array[4]),
  'a sales member cannot set any status on an unassigned lead (AC11)');
select throws_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000f001',
                              '00000000-0000-0000-0000-0000000000e3')$$,
  'P0001', 'FORBIDDEN', 'a sales member cannot reassign a lead to themself');
select throws_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000f001', null)$$,
  'P0001', 'FORBIDDEN', 'a sales member cannot unassign another member''s lead');
select throws_ok($$select public.delete_lead('00000000-0000-0000-0000-00000000f001')$$,
  'P0001', 'FORBIDDEN', 'a sales member cannot delete a lead');
select throws_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000ffff', 'qualified')$$,
  'P0001', 'NOT_FOUND', 'changing the status of a missing lead says so');
select is(pg_temp.lead_j('00000000-0000-0000-0000-00000000f001'),
  (select j from t_snap where k = 'f001'),
  'the other member''s lead is exactly as it was (AC11)');

-- A sales member on their own lead ------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
select pg_temp.take();
select lives_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000f001', 'contacted')$$,
  'the owner changes their own lead''s status');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f001', '{"status":"contacted"}', null, null),
  'only that lead''s status changed: no other lead, no other field, no member (AC11)');
select throws_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000f001', 'won')$$,
  'P0001', 'INVALID', 'a status outside the list is refused with INVALID');
select throws_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000f001', 'New')$$,
  'P0001', 'INVALID', 'statuses are exact: a capitalised one is refused with INVALID');
select throws_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000f001', null)$$,
  'P0001', 'INVALID', 'an empty status is refused with INVALID');
select throws_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e2', 'admin')$$,
  'P0001', 'FORBIDDEN', 'a sales member cannot promote themself');
select throws_ok(
  $$select public.set_member_active('00000000-0000-0000-0000-0000000000e3', false)$$,
  'P0001', 'FORBIDDEN', 'a sales member cannot deactivate another member');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f001', '{"status":"contacted"}', null, null),
  'after the refused changes nothing else moved');

-- Admin (AC13, AC14) -------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
select pg_temp.take();
select lives_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000f001',
                              '00000000-0000-0000-0000-0000000000e3')$$,
  'an admin reassigns any lead');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f001',
                 '{"owner_id":"00000000-0000-0000-0000-0000000000e3"}', null, null),
  'only the owner changed (AC13)');
select pg_temp.take();
select lives_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000f001', 'qualified')$$,
  'an admin changes the status of a lead owned by someone else');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f001', '{"status":"qualified"}', null, null),
  'only the status changed (AC13)');
select pg_temp.take();
select lives_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000f002', s)
      from unnest(array['contacted', 'qualified', 'disqualified', 'new']) as s$$,
  'an admin can set every status, on an unassigned lead too');
select is(pg_temp.state(), pg_temp.expect(null, null, null, null),
  'after going through every status and back to new, everything is as before');
select pg_temp.take();
select lives_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000f002',
                              '00000000-0000-0000-0000-0000000000e1')$$,
  'an admin can assign a lead to an admin (themself)');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f002',
                 '{"owner_id":"00000000-0000-0000-0000-0000000000e1"}', null, null),
  'only the owner changed');
select pg_temp.take();
select lives_ok($$select public.assign_lead('00000000-0000-0000-0000-00000000f002', null)$$,
  'an admin can unassign a lead');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f002', '{"owner_id":null}', null, null),
  'only the owner was cleared');
select throws_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000f001',
                              '00000000-0000-0000-0000-0000000000e4')$$,
  'P0001', 'INACTIVE_MEMBER', 'a lead cannot be assigned to a deactivated member');
select throws_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000f001',
                              '00000000-0000-0000-0000-0000000000e5')$$,
  'P0001', 'INACTIVE_MEMBER', 'a lead cannot be assigned to someone who is not a member');
select throws_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000ffff',
                              '00000000-0000-0000-0000-0000000000e2')$$,
  'P0001', 'NOT_FOUND', 'assigning a missing lead says so');
select throws_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000ffff', 'new')$$,
  'P0001', 'NOT_FOUND', 'an admin changing a missing lead''s status is told so');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f002', '{"owner_id":null}', null, null),
  'the refused assignments changed nothing');

-- Reopening a disqualified lead while another open lead has its email (AC6, AC24) ---------------
reset role;
insert into public.leads
  (id, email_normalized, name, company, language, consent_at, consent_version, status)
values ('00000000-0000-0000-0000-00000000f004', 'one@example.com', 'One old', 'A', 'es', now(),
        'v1', 'disqualified'),
       -- A closed twin of f003 (same email): deleting f003 below must leave it alone.
       ('00000000-0000-0000-0000-00000000f005', 'three@example.com', 'Three old', 'C', 'en', now(),
        'v1', 'disqualified');
set local role authenticated;
select pg_temp.take();
select throws_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000f004', 'new')$$,
  'P0001', 'OPEN_LEAD_EXISTS',
  'reopening a lead while another open lead has the same email is refused with a code');
select is(pg_temp.state(), pg_temp.expect(null, null, null, null),
  'the refused reopening changed nothing');

select pg_temp.take();
select lives_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f002')$$,
  'an admin can claim an unassigned lead too');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f002',
                 '{"owner_id":"00000000-0000-0000-0000-0000000000e1"}', null, null),
  'the admin becomes its owner and nothing else changes');

select pg_temp.take();
select lives_ok($$select public.delete_lead('00000000-0000-0000-0000-00000000f003')$$,
  'an admin deletes a lead');
select is(pg_temp.state(),
  pg_temp.expect('00000000-0000-0000-0000-00000000f003', 'null', null, null),
  'exactly that lead is gone; every other lead and member is untouched (AC14)');
select ok(
  not exists (select 1 from public.enquiries
               where lead_id = '00000000-0000-0000-0000-00000000f003'),
  'its enquiries are gone too (AC14)');
select throws_ok($$select public.delete_lead('00000000-0000-0000-0000-00000000f003')$$,
  'P0001', 'NOT_FOUND', 'deleting a lead twice says it no longer exists');

-- Members (AC15, AC27) -----------------------------------------------------------------------------
select lives_ok(
  $$select public.assign_lead('00000000-0000-0000-0000-00000000f001',
                              '00000000-0000-0000-0000-0000000000e3')$$,
  'an admin gives a lead to sales2');
select pg_temp.take();
select lives_ok(
  $$select public.set_member_active('00000000-0000-0000-0000-0000000000e3', false)$$,
  'an admin deactivates sales2');
select is(pg_temp.state(),
  pg_temp.expect(null, null, '00000000-0000-0000-0000-0000000000e3', '{"active":false}'),
  'only sales2''s active flag changed; they keep their lead (AC15)');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e3","role":"authenticated"}', true);
select throws_ok(
  $$select public.set_lead_status('00000000-0000-0000-0000-00000000f001', 'contacted')$$,
  'P0001', 'FORBIDDEN', 'a deactivated member can no longer change even their own lead (AC15)');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
select throws_ok($$select public.claim_lead('00000000-0000-0000-0000-00000000f001')$$,
  'P0001', 'ALREADY_TAKEN',
  'a lead whose owner was deactivated is still theirs: another member cannot claim it (AC15)');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
select pg_temp.take();
select lives_ok(
  $$select public.set_member_active('00000000-0000-0000-0000-0000000000e3', true)$$,
  'an admin reactivates a member');
select is(pg_temp.state(),
  pg_temp.expect(null, null, '00000000-0000-0000-0000-0000000000e3', '{"active":true}'),
  'only the active flag changed back');
select pg_temp.take();
select throws_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e2', 'owner')$$,
  'P0001', 'INVALID', 'a role other than admin or sales is refused with INVALID');
select throws_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e2', null)$$,
  'P0001', 'INVALID', 'an empty role is refused with INVALID');
select throws_ok(
  $$select public.set_member_active('00000000-0000-0000-0000-0000000000e2', null)$$,
  'P0001', 'INVALID', 'an empty active flag is refused with INVALID');
select throws_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000ff', 'sales')$$,
  'P0001', 'NOT_FOUND', 'changing the role of a missing member says so');
select throws_ok(
  $$select public.set_member_active('00000000-0000-0000-0000-0000000000ff', false)$$,
  'P0001', 'NOT_FOUND', 'deactivating a missing member says so');
select throws_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e1', 'sales')$$,
  'P0001', 'LAST_ADMIN', 'the last active admin cannot demote themself (AC27)');
select throws_ok(
  $$select public.set_member_active('00000000-0000-0000-0000-0000000000e1', false)$$,
  'P0001', 'LAST_ADMIN', 'the last active admin cannot deactivate themself (AC27)');
select is(pg_temp.state(), pg_temp.expect(null, null, null, null),
  'after every refused member change, everything is exactly as before');

-- A role change leaves the active flag alone, and an active change leaves the role alone: each is
-- checked on a member whose other field differs from what a wrong update would write.
select pg_temp.take();
select lives_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e4', 'admin')$$,
  'an admin changes the role of an inactive member');
select is(pg_temp.state(),
  pg_temp.expect(null, null, '00000000-0000-0000-0000-0000000000e4', '{"role":"admin"}'),
  'only the role changed; the member stays inactive');
select pg_temp.take();
select lives_ok(
  $$select public.set_member_active('00000000-0000-0000-0000-0000000000e6', true)$$,
  'an admin reactivates an inactive admin');
select is(pg_temp.state(),
  pg_temp.expect(null, null, '00000000-0000-0000-0000-0000000000e6', '{"active":true}'),
  'only the active flag changed; the member is still an admin');

select pg_temp.take();
select lives_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e2', 'admin')$$,
  'an admin promotes a sales member');
select is(pg_temp.state(),
  pg_temp.expect(null, null, '00000000-0000-0000-0000-0000000000e2', '{"role":"admin"}'),
  'only that member''s role changed');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e6","role":"authenticated"}', true);
select pg_temp.take();
select lives_ok(
  $$select public.set_member_active('00000000-0000-0000-0000-0000000000e6', false)$$,
  'an admin may deactivate themself while another active admin remains (AC27)');
select is(pg_temp.state(),
  pg_temp.expect(null, null, '00000000-0000-0000-0000-0000000000e6', '{"active":false}'),
  'only their own active flag changed');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
select pg_temp.take();
select lives_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e1', 'sales')$$,
  'with another active admin, an admin can step down');
select is(pg_temp.state(),
  pg_temp.expect(null, null, '00000000-0000-0000-0000-0000000000e1', '{"role":"sales"}'),
  'only the stepping-down admin''s role changed');
select throws_ok(
  $$select public.set_member_role('00000000-0000-0000-0000-0000000000e3', 'admin')$$,
  'P0001', 'FORBIDDEN', 'once demoted, the former admin can no longer manage members');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
select lives_ok($$select public.delete_lead('00000000-0000-0000-0000-00000000f002')$$,
  'the newly promoted admin has admin powers at once');

select * from finish();
rollback;
