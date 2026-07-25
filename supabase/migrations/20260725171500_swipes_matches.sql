-- swipes and matches (issue #70, spec #69, domain terms "Swipe" and "Match"): the
-- two tables the Deck writes into, and the whole of what a mutual Like leaves
-- behind. Data model and RLS only — `swipe()`, `undo_swipe()` and the block-
-- dissolves-a-match trigger arrive with the RPCs that write these rows; what ships
-- here is the shape they commit to and the guarantees `get_deck` may rely on.
--
-- Neither table is moderation evidence, so both take ADR 0004's DEFAULT: every user
-- FK cascades, and a deleted account carries its swipes and its matches away with
-- it. Nobody is owed a record of who liked whom.

-- ─────────────────────────────────────────────────────────────────────────────
-- swipes: one athlete's verdict on one other athlete.
-- ─────────────────────────────────────────────────────────────────────────────

create table public.swipes (
  -- Directed, and the direction is not decoration: my Like on you and your Like on
  -- me are two different facts, and it is precisely their coexistence that makes a
  -- Match. Both `on delete cascade`.
  swiper_id uuid not null references auth.users (id) on delete cascade,
  target_id uuid not null references auth.users (id) on delete cascade,

  -- Like or Pass — the two verdicts a card can receive. A Like stands until it
  -- matches; a Pass recycles after 3 days (the deck's own rule, see get_deck).
  direction text not null check (direction in ('like', 'pass')),

  -- When the verdict was cast, and load-bearing rather than informational: the
  -- Pass recycle window is measured from it, and `undo_swipe` will use it to find
  -- the caller's most recent swipe. Stamped by the RPCs that write this table (the
  -- only writers there are — see the REVOKE below), so no client clock reaches it.
  created_at timestamptz not null default now(),

  -- The pair IS the row. An athlete has exactly one live verdict about another, so
  -- re-swiping the same person after a recycled Pass UPSERTS rather than appending:
  -- no swipe history is kept, which is the same "the current fact, not the record
  -- of how we got here" stance `blocks` takes, and it is what keeps `undo_swipe`
  -- one level deep by construction. The index this creates is also the deck's
  -- "have I already swiped this candidate?" probe.
  primary key (swiper_id, target_id),

  -- Nobody swipes themselves — `get_deck` never deals the caller their own card, so
  -- a self-swipe could only ever arrive hand-made.
  constraint swipes_not_self check (swiper_id <> target_id)
);

-- The other direction: "who has liked ME", which is the deck's first tier and the
-- reciprocity test `swipe()` will make before creating a Match. The primary key
-- cannot answer it (wrong leading column), so this index exists for it, ordered so
-- the read is index-only — it wants exactly the swiper ids.
--
-- Deliberately not partial on `direction = 'like'`, though tier 1 only asks about
-- Likes: `target_id` leading is also what the foreign key needs, and without an
-- index on the referencing column, deleting an account would make Postgres scan
-- the whole table to find the swipes pointing at it. One index serves both.
create index swipes_by_target on public.swipes (target_id, direction, swiper_id);

alter table public.swipes enable row level security;

-- NO POLICIES AT ALL, and no client privilege either. Every one of the four verbs
-- belongs to a SECURITY DEFINER RPC, for a reason particular to each:
--
--   - INSERT/UPDATE is `swipe()`, because casting a Like has preconditions RLS
--     cannot express — the 50-a-day cap is a COUNT over this table, and the target
--     must still be dealable — and because the same transaction has to create the
--     Match when the Like turns out to be mutual.
--   - DELETE is `undo_swipe()`, which is one level deep only because it checks the
--     caller's last-undo mark; a plain client delete would be a rewritable history
--     and a way to recycle a Pass early or to cycle the daily quota.
--   - SELECT is nobody's. "Likes are silent — no 'liked you' list for anyone" (spec
--     #69 user story 16) is this line: the deck reads who liked the caller inside
--     `get_deck` and returns those athletes shuffled among the rest, so the fact
--     is USED without ever being told. Even the swiper's own list is withheld,
--     since a swiper reading their own rows learns nothing they need and the
--     absence of a read path is one less thing for a later feature to leak through.
--
-- The table-level REVOKE is the belt-and-braces `reports` and `bans` established:
-- under RLS alone a client SELECT is FILTERED to zero rows rather than refused, and
-- a silent empty result is indistinguishable from "nobody has swiped" at the API
-- boundary. Revoking makes all four fail loudly with 42501. `service_role` is
-- untouched (the e2e fixture arranges rows with it), and so are the definer RPCs,
-- which run as their owner.
revoke select, insert, update, delete on public.swipes from anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- matches: the mutual state two Likes create.
-- ─────────────────────────────────────────────────────────────────────────────

create table public.matches (
  -- A surrogate key, unlike `swipes` and `blocks`, because this row is a HANDLE:
  -- the consent rows FK to it, and `share_whatsapp(match)` / `reveal_whatsapp(match)`
  -- / unmatch all name a Match rather than a pair. An id the client can hold is
  -- also one it cannot fabricate a membership for.
  id uuid primary key default gen_random_uuid(),

  -- The pair, stored in one canonical order. A Match is symmetric — there is no
  -- first and second member of it, whatever the swiping order was — so storing it
  -- ordered is what makes "these two are matched" a single row rather than a
  -- question asked in two directions. Both `on delete cascade`.
  athlete_a uuid not null references auth.users (id) on delete cascade,
  athlete_b uuid not null references auth.users (id) on delete cascade,

  -- When it happened. The Matches tab's badge counts matches newer than the
  -- athlete's `matches_seen_at` mark, so this is the timestamp that mark is
  -- compared against; both are the database's clock. Written only by `swipe()`,
  -- which is the only writer this table has.
  matched_at timestamptz not null default now(),

  -- The CHECK is what makes the ordering canonical rather than conventional. With
  -- it, the unique constraint below cannot be sidestepped by writing the pair the
  -- other way round: (A,B) and (B,A) are not two rows, one of them is simply not a
  -- row at all. It also rules out a self-match, since `a < b` is false when they
  -- are equal.
  constraint matches_canonical_order check (athlete_a < athlete_b),

  -- One Match per pair, and the backstop for the race spec #69 names: two athletes
  -- liking each other in the same instant means two concurrent `swipe()` calls each
  -- finding a reciprocal like and each trying to create the Match. The loser gets
  -- 23505 and reads it as "already matched", which is the truth.
  constraint matches_unique_pair unique (athlete_a, athlete_b)
);

-- "My matches" has to be answerable from either side. The unique constraint's index
-- serves the `athlete_a` half; this one serves the `athlete_b` half, and the
-- foreign key on that column with it (see the swipes index note).
create index matches_by_b on public.matches (athlete_b);

alter table public.matches enable row level security;

-- Both members own the Match, and ownership is exactly two verbs:
--
--   - SELECT is the match list, and it is a plain own-JWT read because everything
--     on this row is already known to both members. Nothing here is private: the
--     card data hangs off `profiles` (authenticated-read since #34), and the one
--     genuinely private thing a Match can carry — a WhatsApp number — lives behind
--     `reveal_whatsapp` and never on this row.
--   - DELETE is unmatch, and making it a plain delete is the `blocks` precedent
--     applied deliberately: dissolution is row deletion, one mechanism everywhere,
--     with no status column and no soft delete. Either member may do it, silently
--     and without the other being told, and the consent rows cascade away with it —
--     which is what makes "dissolving the Match IS revoking the reveal" structural
--     rather than a thing the app remembers to do.
--
-- `(select auth.uid())` is wrapped so Postgres caches it per statement, the
-- recommended RLS pattern. A non-member is FILTERED to nothing rather than refused,
-- which is the honest answer here: a Match they are not in is not a row they are
-- being denied, it is a row that is none of their business, and an error would tell
-- them an id they guessed at was real.
create policy "Members can read their own matches"
  on public.matches
  for select
  to authenticated
  using ((select auth.uid()) in (athlete_a, athlete_b));

create policy "Members can unmatch"
  on public.matches
  for delete
  to authenticated
  using ((select auth.uid()) in (athlete_a, athlete_b));

-- The other two verbs are nobody's, and they are revoked rather than merely left
-- policy-less:
--
--   - INSERT belongs to `swipe()` alone. A Match is not something an athlete
--     declares; it is what the database concludes from two Likes it can see. A
--     client insert would be a match with someone who never liked back — the one
--     forgery this whole cluster exists to prevent.
--   - UPDATE has no honest use at all: changing either member makes it a different
--     Match, and re-dating `matched_at` would move it in and out of the other
--     member's badge count. There is nothing on this row a member is allowed to
--     revise; the only thing they can do to a Match is end it.
--
-- `service_role` is untouched, and so is `swipe()`, which will run as its owner.
revoke insert, update on public.matches from anon, authenticated;
