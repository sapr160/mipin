-- blocks: one athlete's decision that they and another are invisible to each
-- other, everywhere and in both directions (issue #62, spec #57, domain term
-- "Block"). Data model only, deliberately: the button lands with cluster 6's
-- Matches tab, because before swipe no athlete ever sees another. What ships here
-- is the shape cluster 6 consumes and the guarantees it may rely on.
--
-- Not moderation. A Block is a personal preference — the blocked person is never
-- told, nobody reviews it, and it records nothing about anyone's conduct. That one
-- sentence decides almost every choice below: ADR 0004's DEFAULT rather than its
-- evidence carve-out, a row its owner can read and delete, and no snapshots of
-- anything.
--
-- DIRECTED, and one row is enough. The pair (blocker, blocked) has a direction so
-- that undoing MY block never undoes yours, but a single row already means mutual
-- invisibility: whoever consumes this table asks about BOTH directions (see the
-- seam note at the foot of this file). Blocking back is a second, independent row
-- and changes nothing about what either of them sees.

create table public.blocks (
  -- Who decided, and who they decided about. Both `on delete cascade`, which is
  -- ADR 0004's default and the whole of the delete story here: a block is not
  -- evidence, so it must not outlive either account. The blocker leaving takes
  -- their preferences with them; the blocked athlete leaving removes the person
  -- the preference was about, and keeping the row would only leave a dangling id
  -- for a deck query to filter on forever.
  blocker_id uuid not null references auth.users (id) on delete cascade,
  blocked_id uuid not null references auth.users (id) on delete cascade,

  -- When it was decided. Nothing reads it today and nothing is promised about it:
  -- unlike `reports` and `bans`, whose dates are stamped by triggers because they
  -- are evidence someone else acts on, this column is written by the only person
  -- who can write the row at all, about themselves, and is visible to nobody else
  -- (see the policies below). A client that sends a date of its own choosing
  -- misleads only its own author, so it is not worth a trigger to defend. If an
  -- unblock UI ever shows this date, that is the moment to stamp it server-side.
  created_at timestamptz not null default now(),

  -- The pair IS the row: there is nothing else to identify a block by, and a
  -- surrogate id would allow two rows saying the same thing. So blocking someone
  -- twice raises 23505 (the second tap of a button, or two open tabs) — a
  -- duplicate is not an error to show anyone, and cluster 6's caller reads it as
  -- "already blocked".
  --
  -- The index this creates is also the blocker's own read — "everyone I have
  -- blocked" is a prefix scan of it — so no second index is created for that.
  primary key (blocker_id, blocked_id),

  -- Nobody blocks themselves. Harmless today, but a deck query filtering on this
  -- table would make a self-blocked athlete invisible to themselves.
  constraint blocks_not_self check (blocker_id <> blocked_id)
);

-- The other direction: "everyone who has blocked ME", which is the half of the
-- deck's exclusion the primary key cannot answer. Ordered (blocked_id,
-- blocker_id) so that read is index-only — it wants exactly the blocker ids.
--
-- It also serves the `blocked_id` foreign key: without an index on the
-- referencing column, deleting an account would make Postgres scan the whole
-- table to find the blocks pointing at it.
create index blocks_by_blocked on public.blocks (blocked_id, blocker_id);

alter table public.blocks enable row level security;

-- The blocker owns their blocks, and that ownership is all three verbs:
--
--   - INSERT is the act itself, with `auth.uid() = blocker_id` as the whole
--     authorization. The acting user is always the blocker — enforced here rather
--     than only in cluster 6's action, so it holds however the row arrives (a
--     hand-made PostgREST POST included). Without it, anyone could make two
--     strangers invisible to each other.
--   - SELECT is what a deck or a Matches list filters with, and it is also the
--     one place this table differs from `reports`: a reporter can never read what
--     they filed, because that is evidence about somebody else. A block is a
--     preference its owner acts on, so its owner can see it.
--   - DELETE is user story 21 — a fat-thumbed block during the Games has to be
--     recoverable at the data layer. The MVP ships no unblock UI; this policy
--     just keeps the door unwelded, so recovering one needs no schema change.
--
-- `(select auth.uid())` is wrapped so Postgres caches it per statement, the
-- recommended RLS pattern.
create policy "Athletes can block someone, naming themselves as the blocker"
  on public.blocks
  for insert
  to authenticated
  with check ((select auth.uid()) = blocker_id);

create policy "Athletes can read the blocks they made"
  on public.blocks
  for select
  to authenticated
  using ((select auth.uid()) = blocker_id);

create policy "Athletes can undo a block they made"
  on public.blocks
  for delete
  to authenticated
  using ((select auth.uid()) = blocker_id);

-- Everyone else — the blocked athlete first of all — is FILTERED to nothing by
-- those policies rather than refused, and the difference from `reports` is the
-- point rather than an inconsistency. There, a silent empty result would have
-- been a lie about a row that exists, so SELECT is revoked and a client fails
-- loudly. Here that silence IS the feature: "blocking cannot escalate a conflict"
-- (user story 20) means the blocked athlete must not be able to tell a block from
-- its absence, and the same goes for their DELETE, which quietly matches no row
-- they can see. A 42501 would be precisely the notification this design refuses
-- to send.
--
-- UPDATE is the one verb with no honest use: the pair is the key, `created_at`
-- says when that pair was decided, and changing either would make the row a
-- different block. There is no policy for it, and the table-level grant is
-- revoked as well — the same belt-and-braces as `reports` and `bans`, and here it
-- also spares the blocker a silent no-op that reads as a successful edit.
-- `service_role` is untouched.
revoke update on public.blocks from anon, authenticated;

-- Seam obligations for the clusters that consume this table (spec #57, user
-- stories 19/28), settled here so cluster 6 inherits them rather than deciding
-- them again:
--
--   1. The swipe deck excludes anyone with a block row in EITHER direction —
--      `blocker_id = me or blocked_id = me` — because one row means mutual
--      invisibility and the blocked athlete must never learn which of the two it
--      was. Both halves are indexed above.
--   2. The deck also excludes actively banned athletes: a `bans` row with
--      `lifted_at is null` (the partial unique index that `isBanned` reads). A
--      banned athlete keeps their session, so nothing else takes them out of
--      other people's decks.
--   3. Blocking a matched athlete DISSOLVES the match — the map's
--      consent-revocation rule. Invisibility that left an existing conversation
--      standing would be no invisibility at all.
--
-- None of the three is enforceable here: they are properties of queries over
-- tables that do not exist yet. They are obligations on the code that will,
-- recorded in the SQL so a reader of this table finds them where the table is.
