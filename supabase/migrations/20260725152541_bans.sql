-- bans: the Admin's hard removal of a user from the app (issue #61, spec #57,
-- domain term "Ban"). Append-only history, and that is the whole design: a ban is
-- never deleted and never rewritten — lifting one STAMPS it (`lifted_at`), so the
-- table reads as everything that ever happened to an account rather than as its
-- current status. Re-banning someone writes a second row beside the first.
--
-- Rejected alternative (spec #57): a `banned` boolean on the user row. It destroys
-- exactly the history appeals and re-bans need, it collides with the evidence
-- carve-out below, and it would sit on a table clients can write.
--
-- Delete behaviour: the SET NULL carve-out of ADR 0004, the same one `reports`
-- takes and for the same reason. Moderation evidence must not be erasable by its
-- own subject, so the banned user is `on delete set null` beside a snapshot of the
-- name they were banned under. A deleted account leaves the ban standing and still
-- legible.

create table public.bans (
  id uuid primary key default gen_random_uuid(),

  -- Who is banned. Nullable BECAUSE of the carve-out: null means "that account is
  -- gone", never "unknown at the time" — the trigger below refuses an insert that
  -- doesn't name a real athlete.
  user_id uuid references auth.users (id) on delete set null,

  -- The display name as it stood when the ban was applied. A snapshot, not a
  -- lookup: it is what keeps the row meaningful after a SET NULL, and it also
  -- survives a later rename (evidence records who was banned, not what that
  -- account calls itself today). Written by the trigger, never by the caller.
  user_name text not null,

  -- The Admin's own words about this ban: why it happened, what it followed from.
  -- Admin-only in the strongest available sense — this table has no client policy
  -- at all (see below), so the banned athlete cannot read what was written about
  -- them, which is also why the Suspension wall says only that the account is
  -- suspended and where to appeal. Nullable: a ban needs no words to be valid.
  note text,

  created_at timestamptz not null default now(),

  -- When the ban was lifted, and the entirety of "unban" (spec #57 user story 25:
  -- lift = stamp, never delete). Null IS the active state — the gate's whole
  -- question — so an active ban and a lifted one are the same row at two moments,
  -- not two kinds of row.
  lifted_at timestamptz,

  -- A ban cannot be lifted before it was applied. Safe to assert because both
  -- timestamps are the DATABASE's clock and not a caller's (the two triggers
  -- below), so no client skew can produce a negative sentence in the history.
  constraint bans_lifted_after_created check (
    lifted_at is null or lifted_at >= created_at
  )
);

-- At most one ACTIVE ban per user (spec #57), and the reason this is an index
-- rather than a check in application code: "banned" must be a single fact about an
-- account, whoever writes it. Partial, so the history it guards stays unbounded —
-- lifting a ban takes its row out of the index, which is precisely what lets the
-- same athlete be banned again afterwards, as a second row.
--
-- A ban whose user was deleted holds `user_id = null`, and Postgres treats nulls
-- as distinct in a unique index by default, so the carve-out's orphans never
-- collide with each other. That is the wanted behaviour: they are history, and
-- there is no account left for them to be the current fact about.
--
-- It is also the gate's read — "is there an active ban for this user?", made on
-- every request an athlete makes — since (user_id) where lifted_at is null is
-- exactly that question. No second index is created for it.
create unique index bans_one_active_per_user
  on public.bans (user_id)
  where lifted_at is null;

alter table public.bans enable row level security;

-- NO POLICIES AT ALL, deliberately. `reports` grants clients one INSERT because
-- athletes file reports; nobody but the Admin ever writes or reads a ban, so this
-- table's client-facing surface is empty:
--
--   - a banned athlete cannot read their own row, which is what keeps the Admin's
--     `note` admin-only — the wall tells them they are suspended and where to
--     appeal, and nothing about what was written down;
--   - nobody can lift, forge or erase a ban, its subject least of all;
--   - and the roster of banned accounts is not enumerable by anyone.
--
-- Both readers are server-side and use the service role: the Panel (ADR 0006) and
-- the Shell's own gate, which is the one place the app asks whether the athlete in
-- front of it is banned.
--
-- The table-level REVOKE is the same belt-and-braces as `admins` and `reports`:
-- under RLS alone a client SELECT/INSERT/UPDATE/DELETE is FILTERED to nothing
-- rather than refused, and a silent empty result is indistinguishable from "no
-- bans exist" at the API boundary. Revoking the privilege makes all four fail
-- loudly with 42501 instead. `service_role` is untouched; it is the only path.
revoke select, insert, update, delete on public.bans from anon, authenticated;

-- The evidence is the database's own, not the writer's account of it — the same
-- stance `snapshot_report_parties` takes, and it holds here even though the only
-- writer today is trusted. What a ban is ABOUT is the caller's to say (which
-- athlete, and the Admin's note); what it IS gets stamped here:
--
--   - the display name is read from `profiles` at ban time, so the snapshot can
--     never be a name of the writer's choosing and can never drift from the
--     account it names;
--   - `created_at` is now(), so the history cannot be back- or forward-dated;
--   - `lifted_at` opens null, so no insert can arrive pre-lifted — a ban that was
--     never in force is not a thing this table can hold.
--
-- Banning requires an Onboarded athlete; a missing profile row raises, which is
-- also what refuses a ban on an account that has just been deleted. The message is
-- for the operator reading logs.
--
-- SECURITY DEFINER with an empty search_path and every name schema-qualified, the
-- standard definer hardening: the stamped row must be the same whoever writes it,
-- and the snapshot must not depend on what the caller happens to be able to read.
create function public.snapshot_banned_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_name text;
begin
  select display_name into v_user_name
  from public.profiles where id = new.user_id;
  if v_user_name is null then
    raise exception 'a ban must name an athlete';
  end if;

  new.user_name := v_user_name;
  new.created_at := now();
  new.lifted_at := null;
  return new;
end;
$$;

create trigger snapshot_banned_user
  before insert on public.bans
  for each row execute function public.snapshot_banned_user();

-- Lifting is the only UPDATE this table has, and this is what makes it one. An
-- unban sends *some* non-null `lifted_at` (PostgREST cannot send `now()`); the
-- date that lands is the database's, so the lift is stamped by the same clock that
-- stamped the ban and the ordering constraint above can never be tripped by an app
-- server running a second slow.
--
-- A ban that is already lifted keeps the date it was lifted on, whatever an update
-- says — so nothing can re-date a lift, and nothing can un-lift a ban back into
-- force. Re-banning is a NEW row (that is what the partial unique index leaves
-- room for); rewriting the old one would erase the fact that the first ban ended.
--
-- Deliberately silent rather than raising, like `snapshot_report_parties`: the
-- writer's account of the date is simply not the one that counts.
--
-- Untouched by all of this: the `on delete set null` from ADR 0004's carve-out,
-- which arrives here as an UPDATE that changes `user_id` and leaves `lifted_at`
-- exactly as it was. Both branches below are no-ops for it, so deleting a banned
-- account still nulls the FK and leaves the ban standing.
create function public.stamp_ban_lift()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.lifted_at is not null then
    new.lifted_at := old.lifted_at;
  elsif new.lifted_at is not null then
    new.lifted_at := now();
  end if;
  return new;
end;
$$;

create trigger stamp_ban_lift
  before update on public.bans
  for each row execute function public.stamp_ban_lift();
