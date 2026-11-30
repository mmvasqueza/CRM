-- T008 — the only ways a signed-in member changes leads and members.
-- Spec lead-inbox AC10 (claim), AC11 (sales cannot change others' leads, even directly),
-- AC13/AC14 (admin reassigns, changes status, deletes), AC26 (one winner per claim), AC27 (an
-- active admin always remains; enforced by the members trigger from T005).
-- Every function: security definer, empty search_path, callable by `authenticated` only, the
-- caller checked in the database (never trusted from the client). Errors are SQLSTATE P0001 with
-- the code as message: FORBIDDEN, NOT_FOUND, ALREADY_TAKEN, INACTIVE_MEMBER, LAST_ADMIN, plus
-- INVALID (a status, role or active value outside the allowed ones) and OPEN_LEAD_EXISTS
-- (reopening a lead while another open lead has its email). No raw database error reaches the
-- caller from these paths, so no error can quote a row (§0).
-- They run in the default READ COMMITTED isolation, which the last-admin guard relies on.

-- Internal guards -----------------------------------------------------------------------------------
create function public.require_active_member()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_active_member() then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
end;
$$;

create function public.require_active_admin()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_active_admin() then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
end;
$$;

-- Lead actions ----------------------------------------------------------------------------------------
-- Claim: one UPDATE guarded by "still unassigned". Under READ COMMITTED a concurrent claim waits
-- for the row lock, re-checks the condition, and updates nothing, so exactly one wins (AC26).
create function public.claim_lead(p_lead uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.require_active_member();

  update public.leads l
     set owner_id = (select auth.uid())
   where l.id = p_lead and l.owner_id is null;

  if not found then
    if exists (select 1 from public.leads l where l.id = p_lead) then
      raise exception 'ALREADY_TAKEN' using errcode = 'P0001';
    end if;
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
end;
$$;

-- Status: admins on any lead; sales only on a lead they own (AC11, AC13).
create function public.set_lead_status(p_lead uuid, p_status text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  perform public.require_active_member();

  if p_status is null or p_status not in ('new', 'contacted', 'qualified', 'disqualified') then
    raise exception 'INVALID' using errcode = 'P0001';
  end if;

  select l.owner_id into v_owner from public.leads l where l.id = p_lead for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  if not public.is_active_admin() and v_owner is distinct from (select auth.uid()) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- Reopening a disqualified lead while another open lead has the same email would break the
  -- one-open-lead rule (AC6). Say so with a code; the raw error would quote the email.
  begin
    update public.leads l set status = p_status where l.id = p_lead;
  exception when unique_violation then
    raise exception 'OPEN_LEAD_EXISTS' using errcode = 'P0001';
  end;
end;
$$;

-- Assign: admins only (decision queue #3); null unassigns; the new owner must be active.
create function public.assign_lead(p_lead uuid, p_member uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.require_active_admin();

  -- FOR SHARE holds the new owner's row until commit, so a concurrent deactivation waits and
  -- cannot slip in between this check and the update.
  if p_member is not null then
    perform 1 from public.members m where m.user_id = p_member and m.active for share;
    if not found then
      raise exception 'INACTIVE_MEMBER' using errcode = 'P0001';
    end if;
  end if;

  update public.leads l set owner_id = p_member where l.id = p_lead;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
end;
$$;

-- Delete: admins only; enquiries and alert jobs go with it (foreign keys cascade) (AC14).
create function public.delete_lead(p_lead uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.require_active_admin();

  delete from public.leads l where l.id = p_lead;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
end;
$$;

-- Member actions --------------------------------------------------------------------------------------
-- Admins only. The members trigger (T005) raises LAST_ADMIN when a change would leave no active admin.
create function public.set_member_role(p_member uuid, p_role text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.require_active_admin();

  if p_role is null or p_role not in ('admin', 'sales') then
    raise exception 'INVALID' using errcode = 'P0001';
  end if;

  update public.members m set role = p_role where m.user_id = p_member;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
end;
$$;

create function public.set_member_active(p_member uuid, p_active boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.require_active_admin();

  if p_active is null then
    raise exception 'INVALID' using errcode = 'P0001';
  end if;

  update public.members m set active = p_active where m.user_id = p_member;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
end;
$$;

-- Grants ----------------------------------------------------------------------------------------------
revoke execute on function public.require_active_member() from public, anon, authenticated;
revoke execute on function public.require_active_admin() from public, anon, authenticated;

revoke execute on function
  public.claim_lead(uuid),
  public.set_lead_status(uuid, text),
  public.assign_lead(uuid, uuid),
  public.delete_lead(uuid),
  public.set_member_role(uuid, text),
  public.set_member_active(uuid, boolean)
from public, anon;

grant execute on function
  public.claim_lead(uuid),
  public.set_lead_status(uuid, text),
  public.assign_lead(uuid, uuid),
  public.delete_lead(uuid),
  public.set_member_role(uuid, text),
  public.set_member_active(uuid, boolean)
to authenticated;
