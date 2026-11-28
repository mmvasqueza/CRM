-- T007 — the intake: submit_enquiry (lead + enquiry + alert jobs in one transaction), the rate
-- limit, and the alert outbox. Spec lead-inbox AC4, AC6, AC21, AC23, AC24, AC25, AC30, AC31.
-- Both functions are for the intake route's service-role client only (plan §3).

-- Alert outbox ------------------------------------------------------------------------------------
-- One row per (lead event, recipient). The dispatcher (T014) sends due rows; failures are retried
-- for 24 h, then marked failed (AC22, AC29).
create table public.alert_jobs (
  id               uuid primary key default gen_random_uuid(),
  lead_id          uuid not null references public.leads (id) on delete cascade,
  recipient_id     uuid not null references public.members (user_id) on delete cascade,
  kind             text not null check (kind in ('new_lead', 'repeat_enquiry')),
  status           text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts         integer not null default 0 check (attempts >= 0),
  next_attempt_at  timestamptz not null default now(),
  first_attempt_at timestamptz,
  last_error_code  text check (char_length(last_error_code) <= 100),
  created_at       timestamptz not null default now()
);

comment on table public.alert_jobs is
  'Alert outbox. Written by submit_enquiry and the dispatcher (service role); read by active admins.';

create index alert_jobs_due_idx on public.alert_jobs (next_attempt_at) where status = 'pending';
create index alert_jobs_lead_id_idx on public.alert_jobs (lead_id);

alter table public.alert_jobs enable row level security;
revoke all on table public.alert_jobs from anon, authenticated;
grant select on table public.alert_jobs to authenticated;

create policy "active admins read alert jobs"
  on public.alert_jobs
  for select
  to authenticated
  using ((select public.is_active_admin()));

-- Rate limit --------------------------------------------------------------------------------------
-- One row per source (sha256 of IP + salt, computed by the route; the raw IP never reaches here).
-- A window opens at the source's first hit and lasts 10 minutes. Old rows are purged daily (T015).
create table public.intake_rate (
  key_hash     text primary key check (char_length(key_hash) between 1 and 128),
  window_start timestamptz not null default now(),
  count        integer not null default 1 check (count >= 0)
);

comment on table public.intake_rate is 'Intake rate limit per source. Service role only.';

alter table public.intake_rate enable row level security;
revoke all on table public.intake_rate from anon, authenticated;

-- Explicit deny (P16): RLS on, and the only policy for anon/authenticated matches nothing.
create policy "nobody signed in or signed out reads the rate limit"
  on public.intake_rate
  for all
  to anon, authenticated
  using (false)
  with check (false);

create function public.rate_limit_hit(p_key_hash text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  -- One atomic upsert: concurrent hits from one source serialise on the row, none is lost.
  insert into public.intake_rate as r (key_hash, window_start, count)
  values (p_key_hash, now(), 1)
  on conflict (key_hash) do update
    set window_start = case when r.window_start <= now() - interval '10 minutes'
                            then now() else r.window_start end,
        count        = case when r.window_start <= now() - interval '10 minutes'
                            then 1 else r.count + 1 end
  returning r.count into v_count;

  return v_count <= 5;
end;
$$;

revoke execute on function public.rate_limit_hit(text) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text) to service_role;

-- Intake ------------------------------------------------------------------------------------------
-- p keys: name, company, email, phone, company_size, service, challenge, language, consent_at,
-- consent_version. There is no channel key: this path is the website's, so channel is 'website'
-- whatever p carries (AC31). Values are validated by the route (Zod) and again by table checks.
create function public.submit_enquiry(p jsonb)
returns table (lead_id uuid, merged boolean, alert_recipients uuid[])
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_email      text;
  v_consent_at timestamptz;
  v_lead       uuid;
  v_owner      uuid;
  v_merged     boolean := false;
  v_recipients uuid[];
begin
  -- Computed here, not in DECLARE: an error raised in DECLARE escapes the EXCEPTION block below,
  -- and a bad consent_at would then echo the sent value in the error message.
  v_email      := lower(btrim(p ->> 'email'));
  v_consent_at := (p ->> 'consent_at')::timestamptz;

  -- Find the open lead for this email and lock it, or create one. The partial unique index makes
  -- the insert lose cleanly to a concurrent one; we then look again and merge into the winner (AC6).
  -- Bounded: a second look always finds the winner unless it rolled back, so 3 tries are plenty.
  for v_attempt in 1 .. 3 loop
    select l.id, l.owner_id into v_lead, v_owner
      from public.leads l
     where l.email_normalized = v_email and l.status <> 'disqualified'
       for update;

    if found then
      v_merged := true;
      exit;
    end if;

    insert into public.leads as l
      (email_normalized, name, company, phone, company_size, service, language,
       consent_at, consent_version)
    values
      (v_email, p ->> 'name', p ->> 'company', nullif(p ->> 'phone', ''),
       nullif(p ->> 'company_size', ''), nullif(p ->> 'service', ''), p ->> 'language',
       v_consent_at, p ->> 'consent_version')
    on conflict (email_normalized) where status <> 'disqualified' do nothing
    returning l.id into v_lead;

    if v_lead is not null then
      v_owner := null;
      exit;
    end if;
  end loop;

  if v_lead is null then
    raise exception 'INTAKE_RETRY_EXHAUSTED' using errcode = '40001';
  end if;

  insert into public.enquiries
    (lead_id, channel, name, company, phone, company_size, service, challenge, language,
     consent_at, consent_version)
  values
    (v_lead, 'website', p ->> 'name', p ->> 'company', nullif(p ->> 'phone', ''),
     nullif(p ->> 'company_size', ''), nullif(p ->> 'service', ''), p ->> 'challenge',
     p ->> 'language', v_consent_at, p ->> 'consent_version');

  if v_merged then
    update public.leads l set last_enquiry_at = now() where l.id = v_lead;
  end if;

  -- Recipients: the owner of an owned lead (AC23); otherwise every active member (AC21). An owner
  -- who has been deactivated would never see it, so then everyone active is alerted instead.
  select array[m.user_id] into v_recipients
    from public.members m
   where v_merged and m.user_id = v_owner and m.active;

  if v_recipients is null then
    select coalesce(array_agg(m.user_id order by m.user_id), '{}') into v_recipients
      from public.members m
     where m.active;
  end if;

  insert into public.alert_jobs (lead_id, recipient_id, kind)
  select v_lead, r, case when v_merged then 'repeat_enquiry' else 'new_lead' end
    from unnest(v_recipients) as r;

  return query select v_lead, v_merged, v_recipients;
exception
  -- Postgres error texts quote the rejected row or value (email, name, phone...). Keep the error
  -- code, drop the text and detail, so a caller that logs the error cannot log personal data (§0).
  when others then
    raise exception 'INTAKE_REJECTED' using errcode = sqlstate;
end;
$$;

revoke execute on function public.submit_enquiry(jsonb) from public, anon, authenticated;
grant execute on function public.submit_enquiry(jsonb) to service_role;
