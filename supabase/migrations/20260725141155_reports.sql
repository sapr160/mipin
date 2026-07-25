-- reports: one athlete's flag on another, under one of four canned reasons
-- (issue #60, spec #57, domain term "Report"). The whole of the reporter's half is
-- the INSERT below: a Report is write-only for the person who files it — no
-- status, no reply, no list of their own reports — and the reported user is never
-- told. Reading the queue and resolving a Report happen exclusively through the
-- Panel's service-role path (ADR 0006), which is why this table has exactly one
-- client policy.
--
-- User targets only in this cluster. The listing-target column is appended in 5b,
-- when a listings table exists to point at.
--
-- Delete behaviour: the SET NULL carve-out of ADR 0004, and the reason that ADR
-- exists. Every other user FK in the schema cascades; moderation evidence must not
-- be erasable by its own subject, so both parties here are `on delete set null`
-- beside a snapshot of the name they were reported under. A deleted account
-- therefore leaves the Report standing and still legible — "Ana R. reported Beto
-- P. for harassment on the 3rd" — with nothing left to identify either person by.

create table public.reports (
  id uuid primary key default gen_random_uuid(),

  -- Who filed it, and who it is about. Both nullable BECAUSE of the carve-out:
  -- null means "that account is gone", never "unknown at the time" — the trigger
  -- below refuses an insert that doesn't name two real athletes.
  reporter_id uuid references auth.users (id) on delete set null,
  target_id uuid references auth.users (id) on delete set null,

  -- The display names as they stood when the Report was filed. Snapshots, not
  -- lookups: they are what keeps the row meaningful after a SET NULL, and they
  -- also survive a later rename (evidence records who was reported, not what that
  -- account calls itself today). Written by the trigger, never by the caller.
  reporter_name text not null,
  target_name text not null,

  -- The four canned reasons (spec #57 user story 12), as slugs. Canned so that
  -- flagging needs no free text in either language — and so the Panel reads a
  -- queue of reasons rather than a queue of essays. Mirrored by `REPORT_REASONS`
  -- in lib/moderation/reports.ts; e2e/reports.spec.ts asserts the two lists still
  -- agree, the same drift guard the profiles CHECK constraints have.
  reason text not null check (
    reason in ('fake-scam', 'inappropriate-content', 'harassment', 'other')
  ),

  -- Where the Report stands. 'actioned' rather than 'escalated' (spec #57):
  -- escalation is the act of banning, and this row only needs to record that the
  -- Report led to one. Both resolutions keep the row — dismissing takes a Report
  -- out of the queue, never off the record.
  status text not null default 'open' check (
    status in ('open', 'dismissed', 'actioned')
  ),
  resolved_at timestamptz,

  created_at timestamptz not null default now(),

  -- Status and its timestamp move together: an open Report has no resolution
  -- date, a resolved one always does. The pairing belongs to the table, so no
  -- writer can leave a dismissed Report undated or an open one stamped.
  constraint reports_resolution_dated check ((status = 'open') = (resolved_at is null)),

  -- Nobody reports themselves. The two null escapes are for the reader, not for
  -- Postgres: `on delete set null` above is an UPDATE, which re-checks this
  -- constraint, and deleting BOTH parties leaves two nulls — which is fine either
  -- way, since a CHECK is satisfied when its expression is TRUE *or NULL*, so bare
  -- `reporter_id <> target_id` would already survive the carve-out. Spelling the
  -- null cases out says that was considered rather than got away with.
  constraint reports_not_self check (
    reporter_id is null or target_id is null or reporter_id <> target_id
  )
);

-- The queue's one read: open Reports, newest-first (spec #57 user story 15 —
-- fresh problems surface first). Partial, because resolved Reports are history
-- and no view ever pages through them.
create index reports_open_newest_first
  on public.reports (created_at desc)
  where status = 'open';

alter table public.reports enable row level security;

-- The ONE client-reachable operation: an athlete files a Report naming themselves
-- as the reporter. `auth.uid() = reporter_id` is the whole authorization — the
-- acting user is always the reporter, enforced here rather than only in the server
-- action, so it holds however the row arrives (a hand-made PostgREST POST
-- included). `(select auth.uid())` is wrapped so Postgres caches it per statement,
-- the recommended RLS pattern.
create policy "Athletes can file a report naming themselves"
  on public.reports
  for insert
  to authenticated
  with check ((select auth.uid()) = reporter_id);

-- No SELECT/UPDATE/DELETE policies, deliberately — this is the shape of
-- "write-only for the reporter":
--
--   - a reporter cannot read back what they filed, which is what makes reporting
--     carry no social feedback loop (user story 13);
--   - a reported user cannot discover they were reported (user story 14), so a
--     Report can never be weaponized socially;
--   - and nobody can rewrite or delete moderation evidence, its subject least of
--     all.
--
-- The table-level REVOKE is the same belt-and-braces as `admins`: under RLS alone
-- a client SELECT/UPDATE/DELETE is FILTERED to zero rows rather than refused —
-- correct, but a silent empty result is indistinguishable from "no reports exist"
-- at the API boundary. Revoking the privilege makes all three fail loudly with
-- 42501 instead. `service_role` is untouched; it is the Panel's path (ADR 0006).
revoke select, update, delete on public.reports from anon, authenticated;

-- The evidence is the database's own, not the caller's account of it. A Report
-- arrives carrying two facts only — who it is about, and which of the four
-- reasons — and everything else on the row is stamped here:
--
--   - both display names are read from `profiles` at insert time, so a snapshot
--     can never be a name of the reporter's choosing. Without this they would be
--     plain client input: the RLS policy above constrains `reporter_id` and
--     nothing else, so a hand-made POST could file a Report against a real athlete
--     under a name that isn't theirs, and it would read as fact in the Panel
--     forever;
--   - the status opens at 'open' with no resolution date, so no client can inject
--     a row pre-marked 'actioned' into an audit trail;
--   - `created_at` is now(), not a value the caller sends. The queue is
--     newest-first, so a client-chosen future date would pin a Report to the top
--     of the Admin's screen permanently.
--
-- Both parties must be Onboarded athletes; a missing profile row raises, which is
-- also what refuses a Report against an account that has just been deleted. The
-- messages are for the operator reading logs — the reporter is told nothing
-- specific either way (no feedback loop).
--
-- SECURITY DEFINER, unlike the photo triggers, which key off the invoking role on
-- purpose: this one must produce the same row for every writer, and the snapshot
-- must not depend on what the caller happens to be able to read. search_path is
-- pinned empty and every name schema-qualified, the standard definer hardening.
create function public.snapshot_report_parties()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reporter_name text;
  v_target_name text;
begin
  select display_name into v_reporter_name
  from public.profiles where id = new.reporter_id;
  if v_reporter_name is null then
    raise exception 'a report must name an athlete as its reporter';
  end if;

  select display_name into v_target_name
  from public.profiles where id = new.target_id;
  if v_target_name is null then
    raise exception 'a report must name an athlete as its target';
  end if;

  new.reporter_name := v_reporter_name;
  new.target_name := v_target_name;
  new.status := 'open';
  new.resolved_at := null;
  new.created_at := now();
  return new;
end;
$$;

create trigger snapshot_report_parties
  before insert on public.reports
  for each row execute function public.snapshot_report_parties();
