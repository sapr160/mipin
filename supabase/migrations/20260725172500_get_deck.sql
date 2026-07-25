-- get_deck (issue #70, spec #69, ADR 0007, domain term "Deck"): the athlete-facing
-- read that renders other people, and therefore the first function in this app that
-- computes an answer from data the caller's own JWT deliberately cannot see.
--
-- ADR 0007 is the whole shape of it. Three of the deck's exclusions are unaskable
-- by a client at all: `show_me` is owner-only on the private row, a block in the
-- OTHER direction is invisible by design (the silence is the feature), and `bans`
-- has no client policy whatsoever. No widening of any policy could serve this query
-- without also leaking who blocked whom, who is banned, and what everyone's
-- preferences are — so the query runs SECURITY DEFINER over the caller's own JWT,
-- with `auth.uid()` pinning who is asking and every rule enforced inside.
--
-- What that buys, and the reason to keep the rules here rather than in the server
-- action that will call this: the two invariants worth stating out loud —
--
--   * a blocked athlete can never detect the block, and
--   * an athlete never sees a card the app would refuse to let them act on
--
-- live in one auditable place beside the tables that hold them, and are provable at
-- the PostgREST boundary with a real user JWT (e2e/deck.spec.ts). Every rule below
-- that were left to the caller would have to be re-implemented, identically, by
-- every future caller.

-- The mutual-preference test, factored out because the deck applies it TWICE — once
-- as "my show_me admits them", once as "their show_me admits me" — and the two must
-- not be able to drift apart (spec #69 user story 4: preference works in both
-- directions). The vocabulary is asymmetric on purpose: `show_me` is a three-valued
-- audience ('women' | 'men' | 'everyone') and gender is a three-valued identity
-- ('woman' | 'man' | 'nonbinary'), so a nonbinary athlete is dealt only to athletes
-- who chose 'everyone'. That is the only reading of the two vocabularies that does
-- not put someone in an audience they were not asked about.
--
-- IMMUTABLE and pure: it reads no table, so it is safe to expose (it holds no
-- data — it is a truth table over two literals the caller already knows) and the
-- planner may fold it into the deck's WHERE clause. search_path pinned empty.
create function public.show_me_includes(p_show_me text, p_gender text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_show_me = 'everyone'
      or (p_show_me = 'women' and p_gender = 'woman')
      or (p_show_me = 'men' and p_gender = 'man');
$$;

-- The Deck itself: one batch of cards for the calling athlete.
--
-- The returned columns ARE the card (spec #69 user story 2) and nothing more:
-- photo, first name, delegation, sport. Gender is deliberately absent — "gender
-- never displayed on any card" (user story 3) is enforced by this function not
-- returning it, not by the client choosing not to render it. `photo_path` names a
-- private Storage object with no client read policy; the server action that wraps
-- this mints the short-lived signed URL, as everywhere else in the app.
create function public.get_deck()
returns table (
  id uuid,
  display_name text,
  delegation text,
  sport text,
  photo_path text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_gender text;
  v_show_me text;
begin
  if v_uid is null then
    raise exception 'get_deck requires an authenticated caller';
  end if;

  -- The caller's own half of the mutual rules, and the two gates on the CALLER
  -- rather than on the candidates. Spec #69's photo gate cuts both ways — an
  -- approved photo is what lets an athlete appear in decks AND what lets them swipe
  -- — so an athlete without one is dealt nothing here, and a banned athlete is
  -- dealt nothing either: the Suspension wall covers every GET, but a server action
  -- runs no layout, so the athlete-side ban check has to be repeated wherever the
  -- act actually happens (the rule ADR 0006 states for the Panel, twinned).
  --
  -- Both refusals are an EMPTY DECK rather than an exception, because neither is an
  -- error: the UI already knows which state it is in from the athlete's own profile
  -- row, and renders the "you need an approved photo" unlock state or the wall from
  -- that. Raising here would turn an expected state into a failed request.
  select p.gender, pr.show_me
  into v_gender, v_show_me
  from public.profiles p
  join public.profiles_private pr on pr.id = p.id
  where p.id = v_uid
    and p.photo_state = 'approved';

  if v_gender is null then
    return;
  end if;

  if exists (
    select 1 from public.bans b
    where b.user_id = v_uid and b.lifted_at is null
  ) then
    return;
  end if;

  return query
  select c.id, c.display_name, c.delegation, c.sport, c.photo_path
  from public.profiles c
  join public.profiles_private cp on cp.id = c.id
  where
    -- Never myself (user story 5). `get_deck` is the only thing standing between an
    -- athlete and their own card, since every other rule below would happily admit
    -- it: my show_me admits my own gender exactly when it admits people like me.
    c.id <> v_uid

    -- Only approved photos (user story 8). This is also the far side of the gate
    -- applied to the caller above, and it is what keeps unmoderated images out of
    -- the one screen in the app that shows strangers' photographs. `pending`,
    -- `rejected` and no photo at all are one case here, deliberately: a photo that
    -- has not been said yes to is not a photo anyone else may see.
    and c.photo_state = 'approved'

    -- Preference, in both directions (user story 4). Neither half is expressible in
    -- a client query: `show_me` lives on the owner-only private row, so the caller
    -- cannot read a candidate's, and a candidate cannot read the caller's.
    and public.show_me_includes(v_show_me, c.gender)
    and public.show_me_includes(cp.show_me, v_gender)

    -- Already swiped, minus the recycled Passes (user stories 5 and 14). A Like
    -- stands until it matches, so it excludes forever; a Pass excludes for 3 days
    -- and then quietly lets that athlete back in, because in a two-week Games a
    -- hasty no should not be permanent. The window is measured from the swipe's own
    -- timestamp, so backdating a row is all the e2e fixture needs to test it.
    --
    -- This clause is also why matched athletes need no separate exclusion: a Match
    -- exists only where two Likes do, and a Like never recycles.
    and not exists (
      select 1 from public.swipes s
      where s.swiper_id = v_uid
        and s.target_id = c.id
        and (s.direction = 'like' or s.created_at > now() - interval '3 days')
    )

    -- Blocks, in EITHER direction (user story 6). One block row means mutual
    -- invisibility — the obligation the blocks migration recorded for this cluster
    -- — and asking about both directions in one clause is what makes the two
    -- indistinguishable: the athlete who was blocked sees exactly what the athlete
    -- who blocked sees, which is nothing, and no comparison of the two decks can
    -- recover which way the block ran.
    and not exists (
      select 1 from public.blocks b
      where (b.blocker_id = v_uid and b.blocked_id = c.id)
         or (b.blocker_id = c.id and b.blocked_id = v_uid)
    )

    -- Actively banned athletes (user story 7). A ban does not end the banned
    -- athlete's session — the wall keeps it alive so they can appeal or leave — and
    -- it writes nothing to their profile row, so this table is the only thing that
    -- takes them out of other people's decks. `lifted_at is null` is the same
    -- question the Shell gate asks, against the same partial unique index, so an
    -- unban puts them back in circulation with no other repair.
    and not exists (
      select 1 from public.bans bn
      where bn.user_id = c.id and bn.lifted_at is null
    )

  -- The three tiers (user story 11), and the shuffle inside each of them.
  --
  -- Tier 1 is the athletes who have already liked the caller, dealt first so that
  -- swipes tend to land where they will be answered. It must never be legible AS a
  -- tier: shuffling within it is what keeps the deck from reading as a "liked you"
  -- list (user story 16), and it is why the order below is `random()` rather than,
  -- say, the like's recency, which would leak the very thing tier 1 is built to
  -- use silently.
  --
  -- Tier 2 is the recently active, on the 24-hour window spec #69 pins. Tier 3 is
  -- everyone else. A candidate in both 1 and 2 is dealt as 1 — liked-me is the
  -- stronger signal, and CASE takes the first matching branch.
  order by
    case
      when exists (
        select 1 from public.swipes s
        where s.swiper_id = c.id
          and s.target_id = v_uid
          and s.direction = 'like'
      ) then 1
      when cp.last_active_at > now() - interval '24 hours' then 2
      else 3
    end,
    random()

  -- One batch. 20 is spec #69's pinned knob: enough that a fast swiper does not
  -- outrun their deck between refetches, small enough that the client can hold the
  -- cards and their signed photo URLs without either going stale. It is not a
  -- parameter, deliberately — a client-supplied limit is a client-supplied page
  -- size, and this function is the one place the app's whole athlete table is
  -- reachable from an athlete's JWT.
  --
  -- A refetch cannot deal duplicates, because by then the cards it dealt have been
  -- swiped and the already-swiped clause above excludes them.
  limit 20;
end;
$$;
