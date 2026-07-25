-- admins: one row per operator with moderation privilege (issue #58, spec #57,
-- ADR 0006). A row existing IS the privilege the /admin gate admits on — the same
-- shape as "a row in profiles IS Onboarded". Rows are inserted by hand in the
-- Supabase dashboard (adding a moderator stays one click); the e2e fixture's
-- service-role grant/revoke stands in for that act.
--
-- This deliberately replaces #6's "is_admin boolean on profiles", which the photo-
-- moderation lockdown (20260724170000/171000) proved would be both client-writable
-- and world-readable; ADR 0006 has the argument. A separate table with no client
-- write policies has neither problem.
--
-- Cascades from auth.users per ADR 0004: privilege is not moderation evidence
-- (bans and reports are), so deleting the account takes the privilege with it.

create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.admins enable row level security;

-- Self-only SELECT — the ONE client-reachable operation, and the read the
-- server-side gate makes with the session user's own JWT (`requireAdmin`). An
-- authenticated user can therefore learn whether *they* are an admin and nothing
-- else: the roster is not readable across accounts, so no athlete can enumerate
-- who to target.
create policy "Admins can read their own row"
  on public.admins
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- No INSERT/UPDATE/DELETE policies, deliberately: RLS with no policy for a verb
-- denies it outright, so no client JWT can ever grant or revoke privilege. The
-- only writer is the service role, which bypasses RLS (dashboard + e2e fixture).
--
-- Belt and braces, and load-bearing for UPDATE/DELETE: under RLS alone a client
-- DELETE is *filtered* to zero rows rather than refused — correct, but a silent
-- no-op indistinguishable from success at the API boundary. The table-level
-- REVOKE makes all three verbs fail loudly with 42501 instead. (Unlike the
-- column-level revoke in 20260724170000, nothing subsumes a TABLE-level one, so
-- this really does remove the privilege.) `service_role` is untouched — it is the
-- operator path.
revoke insert, update, delete on public.admins from anon, authenticated;
