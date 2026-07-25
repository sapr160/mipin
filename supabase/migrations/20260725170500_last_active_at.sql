-- The activity signal (issue #70, spec #69): when an athlete was last seen in the
-- app, and the only input to the Deck's second tier ("active within 24 hours").
-- Append-only over the profiles migration per ADR 0001 — never edit a pushed file.
--
-- It lives on the PRIVATE row, beside `show_me` and the `*_seen_at` marks, because
-- it is nobody else's business WHEN someone was here: the deck consumes it inside a
-- SECURITY DEFINER function (ADR 0007), never through a client read, so no athlete
-- can build a "who is online" list out of it. That is also why it is not on
-- `profiles`, whose every column is readable by every signed-in athlete.
--
-- Three parts: the column, a trigger that makes it the DATABASE's to write rather
-- than the client's, and the throttled RPC the Shell's gate calls on every request.

-- 1. The column. NOT NULL DEFAULT now() is the same "new athletes start where they
-- are" rule the `*_seen_at` marks take: the row is created with the profile, so a
-- brand-new athlete is active by construction and lands in tier 2 of everyone's
-- deck from their first minute — which is exactly right, since they are, at that
-- moment, the most active person in the app. (Existing rows take the migration's
-- timestamp, the same guarantee applied late.) Idempotent per the acceptance
-- criteria, like the whatsapp column before it: re-adding it is a no-op.
alter table public.profiles_private
  add column if not exists last_active_at timestamptz not null default now();

-- Tier 2 is a range scan over this column restricted to the deck's candidate set,
-- so the planner is free to use either side; the index earns its keep once the
-- athlete table is large enough that "active in the last 24 hours" is a small
-- fraction of it. Plain rather than partial: a partial index on `> now() - 24h`
-- is not possible (now() is not immutable), and there is no static cut-off that
-- stays correct as time passes.
create index if not exists profiles_private_last_active_idx
  on public.profiles_private (last_active_at);

-- 2. Not the client's to write. `profiles_private` has an owner-update policy — it
-- has to, since `update_profile` writes `show_me` and `whatsapp` as the caller — so
-- without this trigger a hand-made PATCH could set this column to any value at all,
-- and a value in the FUTURE would hold that athlete in tier 2 of every deck
-- permanently. That is not a lie about themselves like a client-chosen `created_at`
-- on `blocks` (which the blocks migration deliberately leaves alone); it is a claim
-- that reorders OTHER athletes' decks, so it gets the same treatment the photo
-- moderation columns get.
--
-- Why a trigger and not a column REVOKE: Supabase grants `authenticated` a
-- TABLE-wide UPDATE that subsumes any column-level revoke, and revoking the table
-- UPDATE would break `update_profile` (SECURITY INVOKER — it writes as the caller).
-- The same reasoning, and the same shape, as `reject_client_photo_writes`; see that
-- migration for the full argument.
--
-- It PINS rather than raises, which is where it differs from the photo trigger.
-- There, a client write to `photo_state` is an attempt at a privilege the athlete
-- does not have, and must fail loudly. Here the honest value is always available
-- and never the caller's to know — an athlete's last activity is a fact about their
-- requests, not about their intent — so the write simply doesn't take, and every
-- legitimate client write (`create_profile`, `update_profile`, `mark_tab_seen`,
-- which all name other columns) passes through untouched.
--
-- The role test is the same one the photo trigger uses: PostgREST runs a signed-in
-- request as `authenticated` and an anonymous one as `anon`, so `current_user`
-- inside the trigger names the client roles and nothing else. `touch_last_active`
-- below is SECURITY DEFINER (owner `postgres`), and the operator/service role is
-- `postgres`/`service_role`; all of them fall through, which is what leaves the
-- e2e fixture free to backdate this column for the tier tests.
--
-- SECURITY INVOKER (default) is required, not merely sufficient: it must observe
-- the REAL invoking role rather than an owner. search_path pinned empty, every name
-- schema-qualified.
create or replace function public.pin_last_active_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.last_active_at := now();
    else
      new.last_active_at := old.last_active_at;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists pin_last_active_at on public.profiles_private;
create trigger pin_last_active_at
  before insert or update on public.profiles_private
  for each row execute function public.pin_last_active_at();

-- 3. touch_last_active: the write behind the Shell gate's stamp, and the throttle
-- itself. The gate calls this on every request an athlete makes; the WHERE clause
-- is what turns that stream of calls into at most one write per window, in one
-- statement with no read-then-write race between two open tabs.
--
-- The throttle is here rather than in the app on purpose. It is not an optimisation
-- the caller may skip: an unthrottled stamp would rewrite this row on every page
-- view of every athlete for the whole of the Games, and the window is the only
-- thing keeping a soft ordering signal from becoming the app's hottest write. A
-- caller that forgets it cannot exist, because there is no other way in.
--
-- 15 minutes is a tuning knob pinned by spec #69, not a commitment: it is far
-- shorter than the 24-hour tier it feeds, so the tier boundary is unaffected by it.
--
-- SECURITY DEFINER, which is what lets it past the pin trigger above — the trigger
-- keys on `current_user`, and inside a definer function that is the owner rather
-- than `authenticated`. The id is auth.uid(), never a parameter, so a caller can
-- only ever stamp themselves; there is nothing to forge, since the value written is
-- the database's own clock. search_path pinned empty, every name schema-qualified.
create function public.touch_last_active()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'touch_last_active requires an authenticated caller';
  end if;

  update public.profiles_private
  set last_active_at = now()
  where id = v_uid
    and last_active_at <= now() - interval '15 minutes';
end;
$$;
