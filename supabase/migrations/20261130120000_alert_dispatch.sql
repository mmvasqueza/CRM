-- T014 — the alert dispatcher's two database calls (plan §3 alerts.dispatch). Service role only.
-- Spec lead-inbox AC21, AC22, AC29.
--
-- A claim LEASES each job: attempts + 1, first_attempt_at set once, next_attempt_at pushed past
-- the lease. FOR UPDATE SKIP LOCKED keeps two dispatchers from claiming the same row at the same
-- moment, and the lease keeps a second dispatcher away while the first is still sending, so no
-- job is sent twice. A finish only applies while the caller still holds the lease (its attempt
-- number); a dispatcher that died simply lets the lease expire and the job is tried again.
-- One clock: jobs are created with the database's now(), so a claim without p_now also uses the
-- database's now(), and returns it (claimed_at) for the dispatcher's backoff and 24 h give-up.
-- An app server whose clock runs behind the database would otherwise see a fresh job as not due.

create function public.claim_alert_jobs(p_limit integer, p_now timestamptz default null)
returns table (
  job_id           uuid,
  kind             text,
  attempt          integer,
  first_attempt_at timestamptz,
  lead_id          uuid,
  lead_name        text,
  lead_company     text,
  lead_service     text,
  received_at      timestamptz,
  recipient_email  text,
  claimed_at       timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'INVALID' using errcode = 'P0001';
  end if;

  -- A job whose first attempt is 24 h old is given up here too (AC29), even if every attempt
  -- died before it could record a failure (a crashed or timed-out dispatcher). Only once its
  -- lease has ended: a job another dispatcher is still sending is left to that dispatcher.
  update public.alert_jobs j
     set status = 'failed', last_error_code = 'EXPIRED'
   where j.status = 'pending'
     and j.next_attempt_at <= v_now
     and j.first_attempt_at <= v_now - interval '24 hours';

  -- A deactivated member gets no alerts: their due jobs end as failed, never sent.
  update public.alert_jobs j
     set status = 'failed', last_error_code = 'RECIPIENT_INACTIVE'
    from public.members m
   where m.user_id = j.recipient_id
     and not m.active
     and j.status = 'pending'
     and j.next_attempt_at <= v_now;

  return query
  with due as (
    select j.id
      from public.alert_jobs j
     where j.status = 'pending'
       and j.next_attempt_at <= v_now
     order by j.next_attempt_at, j.id
     limit p_limit
       for update skip locked
  ),
  claimed as (
    update public.alert_jobs j
       set attempts         = j.attempts + 1,
           first_attempt_at = coalesce(j.first_attempt_at, v_now),
           next_attempt_at  = v_now + interval '5 minutes'
      from due
     where j.id = due.id
    returning j.id, j.kind, j.attempts, j.first_attempt_at, j.lead_id, j.recipient_id, j.created_at
  )
  select c.id, c.kind, c.attempts, c.first_attempt_at,
         l.id, l.name, l.company, l.service, c.created_at, m.email, v_now
    from claimed c
    join public.leads   l on l.id = c.lead_id
    join public.members m on m.user_id = c.recipient_id
   order by c.created_at, c.id;
end;
$$;

comment on function public.claim_alert_jobs(integer, timestamptz) is
  'Leases up to p_limit due alert jobs (5 min) and returns what the email needs. Service role only.';

create function public.finish_alert_job(
  p_job             uuid,
  p_attempt         integer,
  p_outcome         text,
  p_next_attempt_at timestamptz,
  p_error_code      text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  if p_outcome is null or p_outcome not in ('sent', 'retry', 'failed') then
    raise exception 'INVALID' using errcode = 'P0001';
  end if;
  if p_outcome = 'retry' and p_next_attempt_at is null then
    raise exception 'INVALID' using errcode = 'P0001';
  end if;

  update public.alert_jobs j
     set status          = case p_outcome when 'retry' then 'pending' else p_outcome end,
         next_attempt_at = case p_outcome when 'retry' then p_next_attempt_at else j.next_attempt_at end,
         last_error_code = case p_outcome when 'sent' then null else left(p_error_code, 100) end
   where j.id = p_job
     and j.status = 'pending'
     and j.attempts = p_attempt;
  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$$;

comment on function public.finish_alert_job(uuid, integer, text, timestamptz, text) is
  'Records the result of one claimed attempt; applies only while the caller holds the lease.';

revoke all on function public.claim_alert_jobs(integer, timestamptz) from public, anon, authenticated;
revoke all on function public.finish_alert_job(uuid, integer, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.claim_alert_jobs(integer, timestamptz) to service_role;
grant execute on function public.finish_alert_job(uuid, integer, text, timestamptz, text) to service_role;
