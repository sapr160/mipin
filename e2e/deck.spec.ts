import {
  type AthleteTraits,
  deleteAccountFromPerfil,
  deleteUser,
  deleteUserIfPresent,
  expect,
  mintSession,
  type MintedUser,
  seedAthlete,
  serviceClient,
  signedInClient,
  skipWithoutLiveAuth,
  test,
} from "./support/auth";
import { profilePhotoPath } from "@/lib/auth/profile-photo";

/**
 * The Deck substrate (issue #70, spec #69, ADR 0007, domain terms "Deck", "Swipe",
 * "Match"): the swipes and matches tables, the activity signal, and `get_deck`.
 *
 * There is no UI to drive — by design, exactly as `blocks.spec.ts` had none: the
 * Matches tab is still a stub, and the cards, the swipe buttons and the match list
 * land in the issues after this one. So this whole spec is the PostgREST boundary
 * with a real athlete JWT, which is both the only surface these objects have today
 * and the surface every future caller reaches them through. The service role
 * appears only to ARRANGE (plant swipes, backdate rows, ban) and to LOOK at what
 * landed; never to prove a rule, since it bypasses the very RLS under test.
 *
 * Two things make a deck spec awkward, and both are answered by conventions rather
 * than by machinery:
 *
 *   1. THE DECK IS GLOBAL. Every eligible athlete in `mipin-test` is a candidate,
 *      including those a spec running in parallel just created. Isolation is
 *      therefore built out of the deck's own rules: every athlete here is a MAN who
 *      shows MEN, and every athlete every other spec creates is a woman (the
 *      constant in `seedProfile`) — so no foreign athlete is ever mutually eligible
 *      with anyone here, and none is ever dealt. The tier test needs a stronger
 *      guarantee still; see its own note.
 *
 *   2. THE BATCH IS CAPPED at 20 cards, so "X is absent" could be satisfied by a
 *      truncated deck rather than by the rule under test. Every membership
 *      assertion below therefore ANCHORS the athlete it is about in tier 1, by
 *      planting their Like on the caller (`anchor`). Tier 1 for a given caller
 *      contains only athletes some test planted a Like from, so it is never more
 *      than a handful and never truncated: an anchored athlete who is missing is
 *      missing because a rule excluded them. The one absence that cannot be
 *      anchored — the caller's own card — is protected by asserting the deck came
 *      back short of the cap instead.
 *
 * Accepted untested, in the spirit of spec #69's own list: that a deck of MORE than
 * 20 eligible athletes comes back as exactly 20 (it would take 21 fixture athletes,
 * against an auth rate limit this suite already runs close to — see
 * `DECK_BATCH_SIZE` for the tripwire that stands in for it), and the distribution
 * of the intra-tier shuffle.
 *
 * Gated behind RUN_DB_CONNECTIVITY=1 like the other live-DB specs, and requires
 * this cluster's migrations pushed to `mipin-test` (`npm run db:push`).
 */

/**
 * The Postgres error codes these tables answer a client with. Asserted rather than
 * "some error happened", so a refusal can't be satisfied by an unrelated failure.
 *   - 42501: insufficient privilege — the table-level REVOKEs on `swipes` and on
 *     the two verbs `matches` withholds;
 *   - 23514: a CHECK — here, the canonical pair order;
 *   - 23505: the unique pair, the backstop for the simultaneous-Like race.
 */
const RLS_DENIED = "42501";
const CHECK_VIOLATED = "23514";
const UNIQUE_VIOLATED = "23505";

/**
 * The batch `get_deck` deals, as spec #69 pins it. Asserted here only as a
 * CEILING, on every deck this spec reads: proving that a deck of 21 eligible
 * athletes comes back as 20 would take 21 fixture athletes, and the auth rate
 * limit this suite already runs close to makes that a poor trade for a tuning
 * knob. What the ceiling does buy is a tripwire — a `get_deck` that lost its
 * LIMIT would fail here the moment the project holds more than 20 eligible
 * athletes — and, in the one test that needs it, evidence that an absence is a
 * rule's doing rather than a truncated batch.
 */
const DECK_BATCH_SIZE = 20;

/** A card as `get_deck` deals it. Note what is not here: gender. */
type DeckCard = {
  id: string;
  display_name: string;
  delegation: string;
  sport: string;
  photo_path: string;
};

/**
 * One signed-in client per athlete, minted once and kept.
 *
 * `signedInClient` signs in every time it is called, and this spec asks the same
 * athlete for their deck over and over — before a rule applies, and after — so
 * without this it would spend dozens of sign-ins on a handful of sessions and push
 * the whole suite into Supabase's auth rate limit, taking unrelated specs down with
 * it. The session is the thing under test, not the act of minting one; that has its
 * own spec.
 */
const sessions = new Map<string, Awaited<ReturnType<typeof signedInClient>>>();

async function clientFor(user: MintedUser) {
  const held = sessions.get(user.id);
  if (held) return held;
  const client = await signedInClient(user);
  sessions.set(user.id, client);
  return client;
}

/**
 * The caller's deck, over their own JWT — the one call every athlete-facing deck
 * read will be made of, and the only way to see another athlete at all.
 */
async function deck(caller: MintedUser): Promise<DeckCard[]> {
  const client = await clientFor(caller);
  const { data, error } = await client.rpc("get_deck");
  expect(error).toBeNull();
  const cards = (data ?? []) as DeckCard[];
  expect(cards.length).toBeLessThanOrEqual(DECK_BATCH_SIZE);
  return cards;
}

async function deckIds(caller: MintedUser): Promise<string[]> {
  return (await deck(caller)).map((card) => card.id);
}

/**
 * An athlete the Deck's rules make eligible: approved photo, and the
 * gender/preference pairing that makes everyone in this spec mutually eligible
 * with everyone else in it and with nobody outside it (isolation device 1 above).
 * Traits override, so a test can break exactly the one rule it is about.
 *
 * One helper for both roles, because eligibility is symmetric — the athlete whose
 * deck a test reads has to be dealable themselves, or they get no deck at all.
 */
async function seedEligible(
  displayName: string,
  traits: AthleteTraits = {},
): Promise<MintedUser> {
  return seedAthlete(displayName, {
    gender: "man",
    showMe: "men",
    photo: "approved",
    ...traits,
  });
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

/**
 * Plant a Swipe with the service role, optionally aged. Arrangement only: `swipe()`
 * is a later issue, and until it exists this table has no writer a client can
 * reach — which is itself one of the things asserted below. `upsert` because the
 * pair is the key, so re-swiping the same athlete replaces the verdict.
 */
async function plantSwipe(
  swiper: MintedUser,
  target: MintedUser,
  direction: "like" | "pass",
  ageInDays = 0,
): Promise<void> {
  const { error } = await serviceClient().from("swipes").upsert({
    swiper_id: swiper.id,
    target_id: target.id,
    direction,
    created_at: daysAgo(ageInDays),
  });
  if (error) throw error;
}

/**
 * Put `candidate` in `caller`'s first tier, by planting the Like that gets them
 * there — the anti-truncation device described at the top. It also says something
 * true: an athlete who liked you is exactly the athlete the deck promises to deal
 * first, so anchoring is not a distortion of the feature but a use of it.
 */
async function anchor(candidate: MintedUser, caller: MintedUser): Promise<void> {
  await plantSwipe(candidate, caller, "like");
}

/** Every swipe touching this athlete, either end, read past the REVOKE. */
async function swipesTouching(userId: string) {
  const { data, error } = await serviceClient()
    .from("swipes")
    .select("swiper_id, target_id, direction")
    .or(`swiper_id.eq.${userId},target_id.eq.${userId}`);
  if (error) throw error;
  return data ?? [];
}

/** The stored activity mark, read past the owner-only policy. */
async function activityOf(userId: string): Promise<string> {
  const { data, error } = await serviceClient()
    .from("profiles_private")
    .select("last_active_at")
    .eq("id", userId)
    .single();
  if (error) throw error;
  return data.last_active_at as string;
}

/** Backdate the activity mark — the whole of what makes tiers testable. */
async function setActivity(userId: string, at: string): Promise<void> {
  const { error } = await serviceClient()
    .from("profiles_private")
    .update({ last_active_at: at })
    .eq("id", userId);
  if (error) throw error;
}

/** Approve a photo the way the Panel does, without it. */
async function approvePhoto(userId: string): Promise<void> {
  const { error } = await serviceClient()
    .from("profiles")
    .update({ photo_state: "approved" })
    .eq("id", userId);
  if (error) throw error;
}

/** Block someone as the blocker themselves — the real path, over their own JWT. */
async function blockAthlete(
  blocker: MintedUser,
  blocked: MintedUser,
): Promise<void> {
  const client = await clientFor(blocker);
  const { error } = await client
    .from("blocks")
    .insert({ blocker_id: blocker.id, blocked_id: blocked.id });
  expect(error).toBeNull();
}

/** Ban an athlete the way the Panel does; the dates and the name are the database's. */
async function banAthlete(userId: string): Promise<string> {
  const { data, error } = await serviceClient()
    .from("bans")
    .insert({ user_id: userId })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

/** Lift it: a stamp, never a delete (the trigger re-dates it with now()). */
async function liftBan(id: string): Promise<void> {
  const { error } = await serviceClient()
    .from("bans")
    .update({ lifted_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

/**
 * Take this test's bans off the table: a ban SURVIVES the deletion of the person it
 * names (ADR 0004), so `deleteUser` does not carry it away, and an unpurged one
 * sits in the Admin's active list for every run that follows.
 */
async function purgeBans(...ids: string[]): Promise<void> {
  const { error } = await serviceClient().from("bans").delete().in("id", ids);
  if (error) throw error;
}

/** The pair in the order the table stores it — the canonical order the CHECK requires. */
function canonicalPair(one: MintedUser, other: MintedUser): [string, string] {
  return [one.id, other.id].sort() as [string, string];
}

/** Plant a Match. `swipe()` is the only real writer; it lands in a later issue. */
async function plantMatch(
  one: MintedUser,
  other: MintedUser,
): Promise<string> {
  const [athlete_a, athlete_b] = canonicalPair(one, other);
  const { data, error } = await serviceClient()
    .from("matches")
    .insert({ athlete_a, athlete_b })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function matchExists(id: string): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from("matches")
    .select("id")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}

test.describe("what the Deck deals", () => {
  skipWithoutLiveAuth();

  test("deals an eligible athlete as a card that carries no gender, and never the caller themselves", async () => {
    const swiper = await seedEligible("Andrés Buscador");
    const candidate = await seedEligible("Bruno Elegible", {
      delegation: "CR",
    });
    try {
      await anchor(candidate, swiper);
      const cards = await deck(swiper);

      // The card is the whole of what the deck says about a person, and the
      // assertion is a whole-object comparison for one reason: gender must be
      // ABSENT, and only an exact key set can prove an absence. "Gender never
      // displayed on any card" (spec #69 user story 3) is enforced by the function
      // not returning it, not by a client choosing not to render it.
      expect(cards.find((card) => card.id === candidate.id)).toEqual({
        id: candidate.id,
        display_name: "Bruno Elegible",
        delegation: "CR",
        sport: "athletics",
        photo_path: profilePhotoPath(candidate.id),
      });

      // Nobody is dealt their own card. Every other rule in the function would
      // happily admit it: an athlete's preference admits their own gender exactly
      // when it admits people like them.
      //
      // This is the one absence in the file that cannot be anchored in tier 1 —
      // `swipes_not_self` forbids liking yourself — so it is protected the other
      // way: a deck that came back short of the cap was not truncated, and the
      // caller's own absence from it is therefore the rule's doing.
      expect(cards.length).toBeLessThan(DECK_BATCH_SIZE);
      expect(cards.map((card) => card.id)).not.toContain(swiper.id);
    } finally {
      await deleteUser(swiper.id);
      await deleteUser(candidate.id);
    }
  });

  test("never deals someone already swiped — until a Pass recycles after 3 days", async () => {
    const swiper = await seedEligible("Camilo Decidido");
    const passed = await seedEligible("Darío Descartado");
    const liked = await seedEligible("Emilio Guardado");
    try {
      await anchor(passed, swiper);
      await anchor(liked, swiper);
      let dealt = await deckIds(swiper);
      expect(dealt).toContain(passed.id);
      expect(dealt).toContain(liked.id);

      // A verdict of either kind takes the card out of the deck.
      await plantSwipe(swiper, passed, "pass");
      await plantSwipe(swiper, liked, "like", 4);
      dealt = await deckIds(swiper);
      expect(dealt).not.toContain(passed.id);
      expect(dealt).not.toContain(liked.id);

      // But only the Pass expires. Aged past the window, that athlete is quietly
      // back — "a hasty no isn't forever in a two-week Games" (user story 14) —
      // while the Like cast four days ago still stands, because a Like stands
      // until it matches.
      await plantSwipe(swiper, passed, "pass", 3.01);
      dealt = await deckIds(swiper);
      expect(dealt).toContain(passed.id);
      expect(dealt).not.toContain(liked.id);
    } finally {
      await deleteUser(swiper.id);
      await deleteUser(passed.id);
      await deleteUser(liked.id);
    }
  });

  test("deals only where 'show me' agrees in both directions", async () => {
    // User story 4, and the reason this rule cannot live in a client query at all:
    // `show_me` is owner-only on the private row, so neither athlete can read the
    // other's half of it.
    const swiper = await seedEligible("Fabián Selectivo");
    const mutual = await seedEligible("Gonzalo Compatible");
    const outsideMyPreference = await seedEligible("Gabriela Ajena", {
      gender: "woman",
    });
    const outsideTheirs = await seedEligible("Hugo Reservado", {
      showMe: "women",
    });
    try {
      for (const athlete of [mutual, outsideMyPreference, outsideTheirs]) {
        await anchor(athlete, swiper);
      }

      const dealt = await deckIds(swiper);
      expect(dealt).toContain(mutual.id);
      expect(dealt).not.toContain(outsideMyPreference.id);
      expect(dealt).not.toContain(outsideTheirs.id);
    } finally {
      await deleteUser(swiper.id);
      await deleteUser(mutual.id);
      await deleteUser(outsideMyPreference.id);
      await deleteUser(outsideTheirs.id);
    }
  });

  test("never deals across a block, whichever direction it runs", async () => {
    // User story 6. The two exclusions are asserted from the SAME vantage point on
    // purpose: what makes a block undetectable is that the athlete looking at their
    // own deck cannot tell whether they blocked or were blocked — both are simply
    // an absence, and there is no third state to compare them against.
    const swiper = await seedEligible("Iván Invisible");
    const iBlocked = await seedEligible("Julio Bloqueado");
    const blockedMe = await seedEligible("Kevin Silencioso");
    const control = await seedEligible("Lucas Testigo");
    // The mirror image: an athlete whose OWN deck must lose the swiper when they
    // block them. Anchored the other way round — the swiper's Like on them — so
    // that the swiper is in their tier 1 and the disappearance can't be truncation.
    const mirror = await seedEligible("Mateo Espejo");
    try {
      for (const athlete of [iBlocked, blockedMe, control]) {
        await anchor(athlete, swiper);
      }
      await anchor(swiper, mirror);

      let dealt = await deckIds(swiper);
      expect(dealt).toContain(iBlocked.id);
      expect(dealt).toContain(blockedMe.id);
      expect(dealt).toContain(control.id);
      expect(await deckIds(mirror)).toContain(swiper.id);

      await blockAthlete(swiper, iBlocked);
      await blockAthlete(blockedMe, swiper);
      await blockAthlete(mirror, swiper);

      dealt = await deckIds(swiper);
      expect(dealt).not.toContain(iBlocked.id);
      expect(dealt).not.toContain(blockedMe.id);
      // The rest of the deck is untouched, so the two absences are the blocks'
      // doing and not a deck that stopped working.
      expect(dealt).toContain(control.id);

      // And invisibility is mutual from one row: the athlete who blocked loses the
      // swiper from their own deck too.
      expect(await deckIds(mirror)).not.toContain(swiper.id);
    } finally {
      await deleteUser(swiper.id);
      await deleteUser(iBlocked.id);
      await deleteUser(blockedMe.id);
      await deleteUser(control.id);
      await deleteUser(mirror.id);
    }
  });

  test("never deals an actively banned athlete, and deals them again once the ban is lifted", async () => {
    // User story 7. A ban leaves no mark on the profile row and does not end the
    // banned athlete's session, so this table is the only thing that takes them out
    // of other people's decks — and `lifted_at is null` is the only thing that puts
    // them back, with no other repair.
    const swiper = await seedEligible("Nicolás Observador");
    const banned = await seedEligible("Óscar Expulsado");
    let banId: string | null = null;
    try {
      await anchor(banned, swiper);
      expect(await deckIds(swiper)).toContain(banned.id);

      banId = await banAthlete(banned.id);
      expect(await deckIds(swiper)).not.toContain(banned.id);

      await liftBan(banId);
      expect(await deckIds(swiper)).toContain(banned.id);
    } finally {
      if (banId) await purgeBans(banId);
      await deleteUser(swiper.id);
      await deleteUser(banned.id);
    }
  });

  test("deals approved photos and nothing else", async () => {
    // User story 8. The three not-approved states are one case here, deliberately:
    // a photo nobody has said yes to is not a photo anyone else may see, and an
    // athlete with no photo at all has nothing to show.
    const swiper = await seedEligible("Pablo Prudente");
    const approved = await seedEligible("Quique Aprobado");
    const pending = await seedEligible("Ramón Pendiente", {
      photo: "pending",
    });
    const rejected = await seedEligible("Simón Rechazado", {
      photo: "rejected",
    });
    const photoless = await seedEligible("Tomás Sin Foto", {
      photo: undefined,
    });
    try {
      for (const athlete of [approved, pending, rejected, photoless]) {
        await anchor(athlete, swiper);
      }

      const dealt = await deckIds(swiper);
      expect(dealt).toContain(approved.id);
      expect(dealt).not.toContain(pending.id);
      expect(dealt).not.toContain(rejected.id);
      expect(dealt).not.toContain(photoless.id);
    } finally {
      await deleteUser(swiper.id);
      await deleteUser(approved.id);
      await deleteUser(pending.id);
      await deleteUser(rejected.id);
      await deleteUser(photoless.id);
    }
  });

  test("deals nothing to a caller who is not dealable themselves", async () => {
    // The photo gate cuts both ways (spec #69): an approved photo is what lets an
    // athlete appear in decks AND what lets them swipe. And a banned athlete gets
    // no deck either — the Suspension wall covers every GET, but a server action
    // runs no layout, so the ban has to be re-asked where the act happens.
    const unapproved = await seedEligible("Ulises Sin Aprobar", {
      photo: "pending",
    });
    const banned = await seedEligible("Vicente Expulsado");
    const candidate = await seedEligible("Wilson Disponible");
    let banId: string | null = null;
    try {
      await anchor(candidate, unapproved);
      await anchor(candidate, banned);

      // Nothing at all — not a filtered deck, an empty one.
      expect(await deckIds(unapproved)).toEqual([]);
      // Approving the photo is the whole of what unlocks it.
      await approvePhoto(unapproved.id);
      expect(await deckIds(unapproved)).toContain(candidate.id);

      expect(await deckIds(banned)).toContain(candidate.id);
      banId = await banAthlete(banned.id);
      expect(await deckIds(banned)).toEqual([]);
    } finally {
      if (banId) await purgeBans(banId);
      await deleteUser(unapproved.id);
      await deleteUser(banned.id);
      await deleteUser(candidate.id);
    }
  });
});

test.describe("the order the Deck deals in", () => {
  skipWithoutLiveAuth();

  test("deals the athletes who liked me first, then the recently active, then the rest", async () => {
    // User story 11, and the one test in this file that needs a deck it can read
    // top to bottom. Its caller is the only NONBINARY athlete in the spec, which is
    // what buys that: every other athlete here shows 'men' and so cannot be dealt
    // to them, and every athlete every other spec creates is a woman. The three
    // below show 'everyone', so they are the only people in the whole project this
    // caller can be dealt — keep it that way if you add tests here.
    //
    // Only inter-tier order is asserted, never intra-tier: the shuffle inside a
    // tier is deliberate (it is what stops tier 1 reading as a "liked you" list),
    // so each tier gets exactly one athlete.
    const swiper = await seedEligible("Ximena Ordenada", {
      gender: "nonbinary",
    });
    const tier: AthleteTraits = { showMe: "everyone" };
    const likedMe = await seedEligible("Yago Interesado", tier);
    const active = await seedEligible("Zacarías Reciente", tier);
    const dormant = await seedEligible("Ariel Ausente", tier);
    try {
      // The liker is deliberately DORMANT: if tier 1 were really "active first"
      // wearing another name, they would sort last rather than first.
      await anchor(likedMe, swiper);
      await setActivity(likedMe.id, daysAgo(3));
      await setActivity(active.id, minutesAgo(5));
      await setActivity(dormant.id, daysAgo(2));

      const dealt = await deckIds(swiper);
      expect(dealt).toContain(likedMe.id);
      expect(dealt).toContain(active.id);
      expect(dealt).toContain(dormant.id);

      // Membership first, then the order among exactly these three — filtered, so
      // that anyone else who somehow qualified cannot change what is being read.
      const ours = dealt.filter((id) =>
        [likedMe.id, active.id, dormant.id].includes(id),
      );
      expect(ours).toEqual([likedMe.id, active.id, dormant.id]);
    } finally {
      await deleteUser(swiper.id);
      await deleteUser(likedMe.id);
      await deleteUser(active.id);
      await deleteUser(dormant.id);
    }
  });
});

test.describe("what no client JWT can reach", () => {
  skipWithoutLiveAuth();

  test("refuses every client verb on swipes, the swiper's own included", async () => {
    // "Likes are silent — no 'liked you' list for anyone" (user story 16) is this
    // table having no client policy and no client privilege. The deck USES who
    // liked the caller, inside `get_deck`, and never tells anyone. Refused loudly
    // rather than filtered to nothing, because an empty result is
    // indistinguishable from "nobody has swiped" at this boundary.
    const swiper = await seedEligible("Bruno Reservado");
    const target = await seedEligible("Cecilio Anotado");
    try {
      await plantSwipe(swiper, target, "like");
      const client = await clientFor(swiper);

      const { error: read } = await client.from("swipes").select("*");
      expect(read?.code).toBe(RLS_DENIED);

      const { error: written } = await client.from("swipes").insert({
        swiper_id: swiper.id,
        target_id: target.id,
        direction: "pass",
      });
      expect(written?.code).toBe(RLS_DENIED);

      const { error: edited } = await client
        .from("swipes")
        .update({ direction: "pass" })
        .eq("swiper_id", swiper.id);
      expect(edited?.code).toBe(RLS_DENIED);

      // Undo is an RPC precisely so that this isn't one: a plain delete would be a
      // rewritable history, an early Pass recycle, and a way to cycle the quota.
      const { error: undone } = await client
        .from("swipes")
        .delete()
        .eq("swiper_id", swiper.id);
      expect(undone?.code).toBe(RLS_DENIED);

      // And none of it moved the row.
      expect(await swipesTouching(swiper.id)).toEqual([
        { swiper_id: swiper.id, target_id: target.id, direction: "like" },
      ]);
    } finally {
      await deleteUser(swiper.id);
      await deleteUser(target.id);
    }
  });

  test("keeps another athlete's preference and last-seen time unreadable, and one's own last-seen time unforgeable", async () => {
    const athlete = await seedEligible("Dario Privado");
    const stranger = await seedEligible("Esteban Curioso");
    try {
      // Both halves of what the deck needs are owner-only, which is the whole
      // reason `get_deck` had to be a definer function (ADR 0007).
      const outsider = await clientFor(stranger);
      const { data: theirs, error } = await outsider
        .from("profiles_private")
        .select("show_me, last_active_at")
        .eq("id", athlete.id);
      expect(error).toBeNull();
      expect(theirs).toEqual([]);

      // An athlete's own private row IS theirs to write — `update_profile` writes
      // show_me through it — so the activity mark is defended by a trigger instead.
      // A forged value is pinned silently rather than refused: the honest value is
      // always available, and the write simply doesn't take.
      const before = await activityOf(athlete.id);
      const own = await clientFor(athlete);
      const { data: written, error: forged } = await own
        .from("profiles_private")
        .update({
          last_active_at: new Date(Date.now() + 86_400_000).toISOString(),
        })
        .eq("id", athlete.id)
        .select("last_active_at");
      expect(forged).toBeNull();
      // The returned row is what makes this assertion mean anything: the UPDATE
      // really did match this athlete's row and really did run — it just wrote what
      // was already there.
      expect(written).toEqual([{ last_active_at: before }]);
      expect(await activityOf(athlete.id)).toBe(before);
    } finally {
      await deleteUser(athlete.id);
      await deleteUser(stranger.id);
    }
  });

  test("shows a Match to its two members, and to nobody else", async () => {
    const one = await seedEligible("Facundo Emparejado");
    const other = await seedEligible("Gael Emparejado");
    const stranger = await seedEligible("Hernán Ajeno");
    let matchId: string | null = null;
    try {
      matchId = await plantMatch(one, other);

      for (const member of [one, other]) {
        const client = await clientFor(member);
        const { data, error } = await client.from("matches").select("id");
        expect(error).toBeNull();
        expect(data?.map((row) => row.id)).toContain(matchId);
      }

      // A non-member is filtered to nothing rather than refused — the honest
      // answer, since an error would confirm that an id they guessed at is real.
      const outsider = await clientFor(stranger);
      const { data: nothing, error: outsideRead } = await outsider
        .from("matches")
        .select("*")
        .eq("id", matchId);
      expect(outsideRead).toBeNull();
      expect(nothing).toEqual([]);

      // Nor can they end someone else's Match: the delete matches no row they can
      // see, which is no row at all.
      const { error: intruded } = await outsider
        .from("matches")
        .delete()
        .eq("id", matchId);
      expect(intruded).toBeNull();
      expect(await matchExists(matchId)).toBe(true);

      // Neither member may declare a Match or revise one. A client insert would be
      // a match with someone who never liked back — the one forgery this cluster
      // exists to prevent — and there is nothing on the row a member may edit.
      const member = await clientFor(one);
      const [athlete_a, athlete_b] = canonicalPair(one, stranger);
      const { error: declared } = await member
        .from("matches")
        .insert({ athlete_a, athlete_b });
      expect(declared?.code).toBe(RLS_DENIED);

      const { error: revised } = await member
        .from("matches")
        .update({ matched_at: new Date().toISOString() })
        .eq("id", matchId);
      expect(revised?.code).toBe(RLS_DENIED);

      // What a member CAN do is unmatch — a plain delete over their own JWT, the
      // `blocks` precedent, and the one mechanism that ends a Match everywhere.
      const { error: unmatched } = await member
        .from("matches")
        .delete()
        .eq("id", matchId);
      expect(unmatched).toBeNull();
      expect(await matchExists(matchId)).toBe(false);
      matchId = null;
    } finally {
      if (matchId) {
        await serviceClient().from("matches").delete().eq("id", matchId);
      }
      await deleteUser(one.id);
      await deleteUser(other.id);
      await deleteUser(stranger.id);
    }
  });

  test("stores a pair one way only, so two simultaneous Likes cannot make two Matches", async () => {
    const one = await seedEligible("Ignacio Simultáneo");
    const other = await seedEligible("Joaquín Simultáneo");
    let matchId: string | null = null;
    try {
      matchId = await plantMatch(one, other);
      const [athlete_a, athlete_b] = canonicalPair(one, other);
      const svc = serviceClient();

      // The same pair again is the same Match, said twice — which is exactly what
      // two `swipe()` calls racing on a mutual Like will produce.
      const { error: duplicate } = await svc
        .from("matches")
        .insert({ athlete_a, athlete_b });
      expect(duplicate?.code).toBe(UNIQUE_VIOLATED);

      // And the pair the other way round is not a second row, it is not a row:
      // without the CHECK, the unique constraint could be walked straight past.
      const { error: reversed } = await svc
        .from("matches")
        .insert({ athlete_a: athlete_b, athlete_b: athlete_a });
      expect(reversed?.code).toBe(CHECK_VIOLATED);
    } finally {
      if (matchId) {
        await serviceClient().from("matches").delete().eq("id", matchId);
      }
      await deleteUser(one.id);
      await deleteUser(other.id);
    }
  });
});

test.describe("what a Swipe and a Match leave behind", () => {
  skipWithoutLiveAuth();

  test("carries both away with a deleted account, through the real deletion flow", async ({
    browser,
  }) => {
    // ADR 0004's DEFAULT, and the deliberate opposite of the carve-out `reports`
    // and `bans` take: neither of these is moderation evidence, so nobody is owed a
    // record of who liked whom. Note the absence of cleanup below — deleting the
    // leaver IS the cleanup, which is the property under test.
    const leaver = await seedEligible("Kevin Marchado");
    const stayer = await seedEligible("Lorenzo Restante");
    let matchId: string | null = null;
    try {
      await plantSwipe(leaver, stayer, "like");
      await plantSwipe(stayer, leaver, "like");
      matchId = await plantMatch(leaver, stayer);
      expect(await swipesTouching(stayer.id)).toHaveLength(2);

      await deleteAccountFromPerfil(browser, leaver);

      expect(await swipesTouching(stayer.id)).toEqual([]);
      expect(await matchExists(matchId)).toBe(false);
      matchId = null;
    } finally {
      if (matchId) {
        await serviceClient().from("matches").delete().eq("id", matchId);
      }
      await deleteUserIfPresent(leaver.id);
      await deleteUser(stayer.id);
    }
  });
});

test.describe("the activity stamp", () => {
  skipWithoutLiveAuth();

  test("writes at most once per throttle window, however often the Shell is driven", async ({
    page,
  }) => {
    // The signal behind the deck's second tier, and the only part of this issue
    // with a surface to drive: the Shell's gate stamps it on every request an
    // athlete makes, and the database throttles that stream to one write per
    // window. Driven as real page loads, because the gate is what is under test —
    // calling the RPC directly would prove the throttle and nothing about the Shell.
    const athlete = await seedEligible("Manuel Presente");
    try {
      // Backdate past the window, so the first load has something to stamp: a
      // freshly created athlete is already marked active (the column's default).
      const stale = minutesAgo(20);
      await setActivity(athlete.id, stale);
      await mintSession(page, athlete);

      await page.goto("/matches");
      const stamped = await activityOf(athlete.id);
      expect(new Date(stamped).getTime()).toBeGreaterThan(
        new Date(stale).getTime(),
      );

      // A second pass through the gate, seconds later — the case the throttle
      // exists for, since without it every page view of every athlete would rewrite
      // this row for the whole of the Games.
      await page.goto("/perfil");
      expect(await activityOf(athlete.id)).toBe(stamped);

      // Once the window has passed, the next request stamps again.
      await setActivity(athlete.id, minutesAgo(20));
      await page.goto("/matches");
      expect(await activityOf(athlete.id)).not.toBe(stamped);
    } finally {
      await deleteUser(athlete.id);
    }
  });
});
