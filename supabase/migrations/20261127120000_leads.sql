-- T006 — leads and their enquiries, one open lead per email, the enquiry channel, row-level security.
-- Spec lead-inbox AC11 (no direct changes to someone else's lead), AC12 (sales sees every lead),
-- AC31 (every enquiry carries a known channel). Constitution P4, P16.
-- Writes happen only through security-definer functions (T007 intake, T008 lead actions):
-- anon and authenticated get SELECT at most, never INSERT/UPDATE/DELETE.

-- Leads -------------------------------------------------------------------------------------------
-- Contact fields are the first enquiry's, kept as sent (decision queue #1); each enquiry keeps its own.
create table public.leads (
  id               uuid primary key default gen_random_uuid(),
  -- trimmed and lower-cased by the intake (AC25); no whitespace anywhere, not empty
  email_normalized text not null check (email_normalized = lower(email_normalized)
                                        and email_normalized ~ '^\S+$'),
  name             text not null check (char_length(name) between 1 and 200),
  company          text not null check (char_length(company) between 1 and 200),
  phone            text check (char_length(phone) <= 30),
  company_size     text check (company_size in ('micro', 'pequena', 'mediana', 'grande')),
  service          text check (service in ('gestion', 'web', 'apps', 'ia', 'automatizacion')),
  language         text not null check (language in ('es', 'en')),
  status           text not null default 'new'
                   check (status in ('new', 'contacted', 'qualified', 'disqualified')),
  -- a deactivated member keeps their leads (AC15); a removed sign-in account leaves them unassigned
  owner_id         uuid references public.members (user_id) on delete set null,
  consent_at       timestamptz not null,
  consent_version  text not null check (char_length(consent_version) between 1 and 20),
  created_at       timestamptz not null default now(),
  last_enquiry_at  timestamptz not null default now()
);

comment on table public.leads is
  'One row per person enquiring. Written only through submit_enquiry (T007) and the lead functions (T008).';

-- At most one open lead per email; a disqualified lead is closed and does not count (AC6, AC24).
-- The merge in submit_enquiry relies on this to stay duplicate-free under concurrent submissions.
create unique index leads_one_open_per_email
  on public.leads (email_normalized)
  where status <> 'disqualified';

-- The list shows newest first (AC16) and filters by owner (AC20).
create index leads_created_at_idx on public.leads (created_at desc);
create index leads_owner_id_idx on public.leads (owner_id);

-- Enquiries ---------------------------------------------------------------------------------------
create table public.enquiries (
  id              uuid primary key default gen_random_uuid(),
  lead_id         uuid not null references public.leads (id) on delete cascade,
  -- set by the CRM, never by the sender; no default, so every writer must name it (AC31).
  -- New channels (chat specs) are added to this list by their own migration.
  channel         text not null check (channel in ('website')),
  name            text not null check (char_length(name) between 1 and 200),
  company         text not null check (char_length(company) between 1 and 200),
  phone           text check (char_length(phone) <= 30),
  company_size    text check (company_size in ('micro', 'pequena', 'mediana', 'grande')),
  service         text check (service in ('gestion', 'web', 'apps', 'ia', 'automatizacion')),
  challenge       text not null check (char_length(challenge) between 1 and 5000),
  language        text not null check (language in ('es', 'en')),
  consent_at      timestamptz not null,
  consent_version text not null check (char_length(consent_version) between 1 and 20),
  submitted_at    timestamptz not null default now()
);

comment on table public.enquiries is
  'One row per submission; the lead detail shows them all. Written only through submit_enquiry (T007).';

create index enquiries_lead_id_idx on public.enquiries (lead_id, submitted_at);

-- Row-level security ------------------------------------------------------------------------------
alter table public.leads enable row level security;
alter table public.enquiries enable row level security;

revoke all on table public.leads, public.enquiries from anon, authenticated;
grant select on table public.leads, public.enquiries to authenticated;

create policy "active members read all leads"
  on public.leads
  for select
  to authenticated
  using ((select public.is_active_member()));

create policy "active members read all enquiries"
  on public.enquiries
  for select
  to authenticated
  using ((select public.is_active_member()));
