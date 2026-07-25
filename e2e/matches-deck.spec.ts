import type { Page } from "@playwright/test";
import {
  type AthleteTraits,
  clientFor,
  deleteUser,
  expect,
  mintSession,
  type MintedUser,
  seedAthlete,
  serviceClient,
  skipWithoutLiveAuth,
  test,
} from "./support/auth";
import { PNG } from "./support/image";
import {
  PHOTO_BUCKET,
  type PhotoState,
  profilePhotoPath,
} from "@/lib/auth/profile-photo";

/**
 * The Deck on the Matches tab (issue #71, spec #69, domain terms "Deck", "Tab"):
 * what an athlete actually sees when they open the tab that used to say "muy
 * pronto". The database half was proven at the PostgREST boundary in
 * `deck.spec.ts`; this is the browser boundary, which is the repo's primary seam
 * and the only place the batching, the photo gate and the two standing-still
 * states exist at all.
 *
 * ISOLATION. The Deck is global — every eligible athlete in `mipin-test` is a
 * candidate, including ones a spec running in parallel just created — and a UI
 * spec cannot filter what it reads the way a query can. Two devices, and both are
 * built out of the Deck's own rules:
 *
 *   1. EVERY ATHLETE HERE IS A WOMAN WHO SHOWS WOMEN. `deck.spec.ts` pins the
 *      opposite convention (men who show men, plus one nonbinary caller who is
 *      dealt only athletes showing 'everyone'), so no athlete of that spec is ever
 *      mutually eligible with one of this spec, in either direction — keep both
 *      conventions if you add tests to either file.
 *
 *   2. THE CALLER'S DECK IS DRAINED FIRST (`drainDeck`), by liking everyone in it
 *      through the service role, before this spec's own candidates are created.
 *      Device 1 cannot cover everything: a handful of specs approve a photo on an
 *      athlete who took `seedProfile`'s defaults (a woman who shows everyone), and
 *      such an athlete IS mutually eligible with the ones here. Draining takes
 *      whoever exists at that moment out of the Deck for good — a Like never
 *      recycles — so what the browser is then dealt is this test's own people.
 *      Assertions still read relatively (this name appears, that one never does,
 *      no name twice) so that an athlete created by another spec a second later
 *      can lengthen a Deck without failing anything.
 *
 * Arrangement helpers are local rather than shared with `deck.spec.ts` — the house
 * style for this suite (`blocks.spec.ts` and `deck.spec.ts` each carry their own
 * `blockAthlete`), and here also a necessity: the two files' `seedEligible`s pin
 * deliberately incompatible preferences, which is device 1. What is genuinely
 * shared infrastructure rather than arrangement — the memoised session — lives in
 * `support/auth.ts` with the rest of the fixture.
 *
 * ACCEPTED UNTESTED, in the spirit of spec #69's own list: that a batch is exactly
 * twenty (it would take 21 fixture athletes against an auth rate limit this suite
 * already runs close to — `deck.spec.ts` records the same trade-off), and that the
 * refetch fires at exactly three remaining rather than at some other low number.
 * What IS asserted is the behaviour both numbers exist for: the Deck goes back for
 * more before the athlete runs out, and never deals the same athlete twice.
 *
 * Gated behind RUN_DB_CONNECTIVITY=1 like the other live-DB specs, and requires
 * this cluster's migrations pushed to `mipin-test` (`npm run db:push`).
 */

/**
 * An athlete this spec's Deck can deal: an approved photo, and the preference
 * pairing that makes everyone here mutually eligible with everyone else here and
 * with nobody outside it (isolation device 1). Traits override, so a test can
 * break exactly the rule it is about.
 */
async function seedEligible(
  displayName: string,
  traits: AthleteTraits = {},
): Promise<MintedUser> {
  return seedAthlete(displayName, {
    gender: "woman",
    showMe: "women",
    photo: "approved",
    ...traits,
  });
}

/** The caller's Deck over their own JWT — the same call the page's server render makes. */
async function deckIds(caller: MintedUser): Promise<string[]> {
  const client = await clientFor(caller);
  const { data, error } = await client.rpc("get_deck");
  expect(error).toBeNull();
  return ((data ?? []) as { id: string }[]).map((card) => card.id);
}

/**
 * Empty this athlete's Deck by liking everyone left in it (isolation device 2).
 * A Like never recycles, so drained stays drained; the loop is because one call
 * only sees one batch. Plants the rows with the service role because `swipe()`
 * belongs to the next issue — the Deck is display-only today.
 */
async function drainDeck(caller: MintedUser): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    const ids = await deckIds(caller);
    if (ids.length === 0) return;

    const { error } = await serviceClient()
      .from("swipes")
      .upsert(
        ids.map((id) => ({
          swiper_id: caller.id,
          target_id: id,
          direction: "like",
        })),
      );
    // 23503 is the swipes → auth.users foreign key: a parallel spec deleted one
    // of the athletes this batch named, between the Deck being read and the rows
    // being written. The insert is all-or-nothing, so nothing landed — but the
    // athlete who vanished is exactly what draining wanted, and the next round
    // reads a Deck that no longer contains them. Any other error is a real fault.
    if (error && error.code !== "23503") throw error;
  }
  throw new Error("the Deck would not drain — is something creating athletes?");
}

/**
 * Put `candidate` in `caller`'s first tier by planting the Like that gets them
 * there. Not decoration: it is what keeps this spec's own athletes ahead of any
 * latecomer the drain could not have caught, so a browse stays short.
 */
async function anchor(candidate: MintedUser, caller: MintedUser): Promise<void> {
  const { error } = await serviceClient().from("swipes").upsert({
    swiper_id: candidate.id,
    target_id: caller.id,
    direction: "like",
  });
  if (error) throw error;
}

/** Move a photo through the moderation states the Panel would, without it. */
async function setPhotoState(
  userId: string,
  state: PhotoState,
): Promise<void> {
  const { error } = await serviceClient()
    .from("profiles")
    .update({ photo_state: state, photo_path: profilePhotoPath(userId) })
    .eq("id", userId);
  if (error) throw error;
}

/** Real bytes behind an approved photo, so the card renders an actual image. */
async function uploadPhoto(userId: string): Promise<void> {
  const { error } = await serviceClient()
    .storage.from(PHOTO_BUCKET)
    .upload(profilePhotoPath(userId), PNG, {
      contentType: "image/png",
      upsert: true,
    });
  if (error) throw error;
}

async function removePhoto(userId: string): Promise<void> {
  await serviceClient()
    .storage.from(PHOTO_BUCKET)
    .remove([profilePhotoPath(userId)]);
}

/** The name on the card in front of the athlete right now. */
function cardName(page: Page) {
  return page.getByTestId("profile-card").getByRole("heading");
}

/**
 * Browse the Deck to its end, collecting the name on every card — the whole of
 * what an athlete can do with it in this issue (Like and Pass land in the next).
 * Each advance waits for the card it just left to be gone, so no name is read
 * twice off a screen that hasn't repainted, and the loop is bounded so a Deck that
 * refuses to run out fails loudly instead of hanging.
 */
async function browseDeck(page: Page, limit = 15): Promise<string[]> {
  const names: string[] = [];
  const empty = page.getByTestId("deck-empty");

  for (let card = 0; card < limit; card += 1) {
    await expect(cardName(page).or(empty)).toBeVisible();
    if (await empty.isVisible()) return names;

    const name = (await cardName(page).textContent())?.trim() ?? "";
    names.push(name);

    await page.getByTestId("deck-next").click();
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toHaveCount(0);
  }

  throw new Error(`the Deck did not run out within ${limit} cards`);
}

test.describe("the Deck on the Matches tab", () => {
  skipWithoutLiveAuth();
  test.use({ locale: "es-DO" });

  test("opens on a real athlete's card — photo, name, delegation and sport, in the reader's language and never a word about gender", async ({
    page,
  }) => {
    const swiper = await seedEligible("Valeria Descubridora");
    let candidate: MintedUser | null = null;
    let outsidePreference: MintedUser | null = null;
    try {
      await drainDeck(swiper);
      candidate = await seedEligible("Bruna Elegible", { delegation: "CR" });
      // Excluded by the swiper's own "show me", which is the half of the mutual
      // rule the caller owns. The other half, and both of them at the API level,
      // are `deck.spec.ts`'s.
      outsidePreference = await seedEligible("Hugo Ajeno", { gender: "man" });
      await anchor(candidate, swiper);
      await anchor(outsidePreference, swiper);
      await uploadPhoto(candidate.id);

      await mintSession(page, swiper);
      await page.goto("/matches");

      // The card is the athlete, and the four things spec #69 says it carries.
      await expect(page.getByTestId("deck")).toBeVisible();
      await expect(cardName(page)).toHaveText("Bruna Elegible");
      await expect(page.getByTestId("profile-card")).toContainText(
        "Costa Rica · Atletismo",
      );

      // Gender is on nobody's card (user story 3). It is absent from `get_deck`'s
      // result and from the card type, so this is a regression tripwire for both.
      await expect(page.getByTestId("profile-card")).not.toContainText(
        /Mujer|Hombre|No binario|Woman|Man|Non-binary/,
      );

      // The reader's language, resolved from the stored vocabulary codes where the
      // card is drawn — so the batch already in hand simply re-renders.
      // `exact`, because "Siguiente" contains "en" and the accessible-name match
      // is otherwise a case-insensitive substring.
      await page.getByRole("button", { name: "EN", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(cardName(page)).toHaveText("Bruna Elegible");
      await expect(page.getByTestId("profile-card")).toContainText(
        "Costa Rica · Athletics",
      );

      // Nobody the preference excludes is ever dealt, and the Deck says so itself
      // when it runs out (user story 12) rather than going blank.
      const browsed = await browseDeck(page);
      expect(browsed).toContain("Bruna Elegible");
      expect(browsed).not.toContain("Hugo Ajeno");
      await expect(page.getByTestId("deck-empty")).toBeVisible();
      await expect(page.getByTestId("deck-empty")).toContainText(
        "No more athletes right now",
      );
    } finally {
      if (candidate) {
        await removePhoto(candidate.id);
        await deleteUser(candidate.id);
      }
      if (outsidePreference) await deleteUser(outsidePreference.id);
      await deleteUser(swiper.id);
    }
  });

  test("shows the photo only through a short-lived signed URL, with the bucket itself closed", async ({
    page,
  }) => {
    const swiper = await seedEligible("Carmen Miradora");
    let candidate: MintedUser | null = null;
    try {
      await drainDeck(swiper);
      candidate = await seedEligible("Delia Fotografiada");
      await anchor(candidate, swiper);
      await uploadPhoto(candidate.id);

      await mintSession(page, swiper);
      await page.goto("/matches");
      await expect(cardName(page)).toHaveText("Delia Fotografiada");

      const src = await page.getByTestId("profile-photo").getAttribute("src");
      expect(src).toBeTruthy();

      // A signed object URL, not a public one — the bucket has no client read
      // policy at all, so this token is the only thing that opens the object.
      const url = new URL(src!);
      expect(url.pathname).toContain(
        `/storage/v1/object/sign/${PHOTO_BUCKET}/${profilePhotoPath(candidate.id)}`,
      );
      const token = url.searchParams.get("token");
      expect(token).toBeTruthy();

      // Short-lived, because a signed URL is a bearer token: minutes, never hours.
      expect(tokenLifetimeSeconds(token!)).toBeGreaterThan(0);
      expect(tokenLifetimeSeconds(token!)).toBeLessThanOrEqual(600);

      // It really is the picture — and the same object without the token is not.
      const signed = await fetch(src!);
      expect(signed.ok).toBe(true);
      const unsigned = await fetch(
        `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${PHOTO_BUCKET}/${profilePhotoPath(candidate.id)}`,
      );
      expect(unsigned.ok).toBe(false);
    } finally {
      if (candidate) {
        await removePhoto(candidate.id);
        await deleteUser(candidate.id);
      }
      await deleteUser(swiper.id);
    }
  });

  test("replaces the Deck with the unlock state in every un-approved photo state, and never closes the match list", async ({
    page,
  }) => {
    // The photo gate, precisely as spec #69 draws it: no photo, a pending one and
    // a rejected one are one case to the athlete — the Deck is not open yet — and
    // the OTHER segment stays reachable throughout, because a photo replacement
    // pauses swiping and must never hold an athlete's matches hostage (user
    // story 10).
    const athlete = await seedEligible("Nadia Sin Aprobar", {
      photo: undefined,
    });
    try {
      await mintSession(page, athlete);

      for (const state of [null, "pending", "rejected"] as const) {
        if (state) await setPhotoState(athlete.id, state);
        await page.goto("/matches");

        await expect(page.getByTestId("deck-locked")).toBeVisible();
        await expect(page.getByTestId("deck")).toHaveCount(0);
        await expect(page.getByTestId("deck-empty")).toHaveCount(0);
        await expect(page.getByTestId("deck-locked")).toContainText(
          "Necesitas una foto aprobada",
        );

        // The tab still renders, which is the whole point of gating the Deck
        // rather than the tab.
        await page.getByTestId("matches-segment-list").click();
        await expect(page.getByTestId("match-list")).toBeVisible();
        await expect(page.getByTestId("deck-locked")).toHaveCount(0);
        await page.getByTestId("matches-segment-deck").click();
      }

      // And the link out says where to go, in one tap.
      await page.getByTestId("deck-locked-perfil").click();
      await expect(page).toHaveURL(/\/perfil$/);

      // Approving is the whole of what unlocks it (the object is absent, so the
      // card would fall back to the placeholder — the gate is about the STATE).
      await setPhotoState(athlete.id, "approved");
      await page.goto("/matches");
      await expect(page.getByTestId("deck-locked")).toHaveCount(0);
    } finally {
      await deleteUser(athlete.id);
    }
  });

  test("says so, bilingually, when there is nobody left to deal", async ({
    page,
  }) => {
    const athlete = await seedEligible("Paula Sola");
    try {
      await drainDeck(athlete);
      await mintSession(page, athlete);
      await page.goto("/matches");

      await expect(page.getByTestId("deck-empty")).toBeVisible();
      await expect(page.getByTestId("deck-empty")).toContainText(
        "No hay más atletas por ahora",
      );
      await expect(page.getByTestId("deck-next")).toHaveCount(0);

      // `exact`, because "Siguiente" contains "en" and the accessible-name match
      // is otherwise a case-insensitive substring.
      await page.getByRole("button", { name: "EN", exact: true }).click();
      await expect(page.getByTestId("deck-empty")).toContainText(
        "No more athletes right now",
      );
    } finally {
      await deleteUser(athlete.id);
    }
  });

  test("fetches another batch as the Deck runs low, and never deals the same athlete twice", async ({
    page,
  }) => {
    // The batch contract (spec #69: batches of 20, refetch at ≤3 remaining),
    // driven the only way a browser can see it. Four athletes are dealt in the
    // page's own render; a fifth is created AFTERWARDS, so their appearing on
    // screen is proof the client went back for more — no counting of requests,
    // just a card that did not exist when the page loaded.
    const swiper = await seedEligible("Renata Constante");
    const dealt: MintedUser[] = [];
    let latecomer: MintedUser | null = null;
    try {
      await drainDeck(swiper);
      for (const name of [
        "Sofía Primera",
        "Tania Segunda",
        "Úrsula Tercera",
        "Valentina Cuarta",
      ]) {
        const athlete = await seedEligible(name);
        await anchor(athlete, swiper);
        dealt.push(athlete);
      }

      await mintSession(page, swiper);
      await page.goto("/matches");
      await expect(page.getByTestId("deck")).toBeVisible();

      latecomer = await seedEligible("Wanda Tardía");
      await anchor(latecomer, swiper);

      const browsed = await browseDeck(page);

      // Everyone dealt at page load, plus the one who only existed after it.
      for (const name of [
        "Sofía Primera",
        "Tania Segunda",
        "Úrsula Tercera",
        "Valentina Cuarta",
        "Wanda Tardía",
      ]) {
        expect(browsed).toContain(name);
      }

      // No duplicates — the refetch re-deals everyone (nothing records a verdict
      // until Like and Pass ship), so this is the hand's own memory doing its job.
      expect(new Set(browsed).size).toBe(browsed.length);
      await expect(page.getByTestId("deck-empty")).toBeVisible();
    } finally {
      if (latecomer) await deleteUser(latecomer.id);
      for (const athlete of dealt) await deleteUser(athlete.id);
      await deleteUser(swiper.id);
    }
  });
});

/**
 * How long a Supabase signed-URL token is good for. Its payload is a plain JWT
 * body carrying `iat` and `exp`; nothing here trusts the signature (the server
 * does that), it only reads how wide the window is.
 */
function tokenLifetimeSeconds(token: string): number {
  const payload = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString("utf8"),
  ) as { iat: number; exp: number };
  return payload.exp - payload.iat;
}
