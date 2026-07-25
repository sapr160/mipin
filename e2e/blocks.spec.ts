import {
  deleteAccountFromPerfil,
  deleteUser,
  deleteUserIfPresent,
  expect,
  type MintedUser,
  seedAthlete,
  serviceClient,
  signedInClient,
  skipWithoutLiveAuth,
  test,
} from "./support/auth";

/**
 * Blocks (issue #62, spec #57, domain term "Block"): one athlete's decision that
 * they and another are invisible to each other, everywhere, in both directions.
 *
 * There is no button to drive — by design. The athlete-facing affordance lands
 * with cluster 6's Matches tab, since before swipe no athlete ever sees another
 * (spec #57), so this whole spec is the API boundary: a real user JWT against
 * PostgREST, which is the only surface the table has today and the surface every
 * future caller will reach it through. Nothing here uses the service role except
 * to look at what actually landed — the service role bypasses the very RLS under
 * test.
 *
 * What the table promises, and what each describe below pins down:
 *   - the blocker owns their blocks: they may make one, see it, and undo it;
 *   - nobody else has visibility of any kind — not the blocked athlete, not a
 *     stranger (user story 20: blocking carries no notification and no trace);
 *   - a block is personal preference, not moderation evidence, so it dies with
 *     either account (ADR 0004's default, and the opposite of `reports`/`bans`).
 */

/** The Postgres error codes the table answers a client with.
 *   - 42501: insufficient privilege — the RLS policy's refusal, and the
 *     table-level REVOKE's for the one verb a block has no use for;
 *   - 23514: the self-block CHECK;
 *   - 23505: the composite primary key — the same block, twice.
 */
const RLS_DENIED = "42501";
const CHECK_VIOLATED = "23514";
const UNIQUE_VIOLATED = "23505";

/** The blocks one athlete has made, read past RLS with the service role. */
async function blocksMadeBy(blockerId: string) {
  const { data, error } = await serviceClient()
    .from("blocks")
    .select("*")
    .eq("blocker_id", blockerId);
  if (error) throw error;
  return data ?? [];
}

/** Whether this exact directed pair is on the table, whoever can see it. */
async function blockExists(
  blockerId: string,
  blockedId: string,
): Promise<boolean> {
  const made = await blocksMadeBy(blockerId);
  return made.some((row) => row.blocked_id === blockedId);
}

/**
 * Block someone as the blocker themselves, over their own JWT — the call cluster
 * 6's button will make, and the only way a block is ever written. Deliberately
 * not a service-role helper: routing even the fixtures through the policy is what
 * keeps a setup step from proving something the app can't do.
 */
async function blockAthlete(
  blocker: MintedUser,
  blocked: MintedUser,
): Promise<void> {
  const client = await signedInClient(blocker);
  const { error } = await client
    .from("blocks")
    .insert({ blocker_id: blocker.id, blocked_id: blocked.id });
  expect(error).toBeNull();
}

test.describe("the blocks table at the API boundary", () => {
  skipWithoutLiveAuth();

  test("an athlete may make, see and undo their own blocks, and nothing else", async () => {
    // The blocker's whole surface, and the reason it is three verbs rather than
    // one: insert is the block, select is what a Matches tab will filter with,
    // and delete is user story 21 — a fat-thumbed block during the Games has to
    // be recoverable at the data layer even though the MVP ships no unblock UI.
    const blocker = await seedAthlete("Alba Bloqueadora");
    const blocked = await seedAthlete("Bruno Bloqueado");
    try {
      const client = await signedInClient(blocker);

      // The sanctioned insert: the caller names themselves as the blocker.
      const { error: made } = await client
        .from("blocks")
        .insert({ blocker_id: blocker.id, blocked_id: blocked.id });
      expect(made).toBeNull();

      // And they can read it back — the one place this table differs from
      // `reports`, where the filer can never see what they filed. A block is not
      // evidence about someone else; it is a preference its owner acts on.
      const { data: mine, error: read } = await client
        .from("blocks")
        .select("blocker_id, blocked_id");
      expect(read).toBeNull();
      expect(mine).toEqual([
        { blocker_id: blocker.id, blocked_id: blocked.id },
      ]);

      // Blocking the same person twice is the same block, not a second one: the
      // composite key says so, in the same statement that tried to write. The
      // seam cluster 6 inherits — its button must read 23505 as "already
      // blocked" and not as a failure.
      const { error: again } = await client
        .from("blocks")
        .insert({ blocker_id: blocker.id, blocked_id: blocked.id });
      expect(again?.code).toBe(UNIQUE_VIOLATED);

      // Blocking on someone else's behalf is refused by the policy — the acting
      // user is always the blocker, and that is the database's rule, not a
      // server action's. Without it, a hand-made POST could make two strangers
      // invisible to each other.
      const { error: forged } = await client
        .from("blocks")
        .insert({ blocker_id: blocked.id, blocked_id: blocker.id });
      expect(forged?.code).toBe(RLS_DENIED);

      // Nobody blocks themselves. It would be a harmless no-op today and a
      // self-erasing athlete the moment a deck query filters on this table.
      const { error: self } = await client
        .from("blocks")
        .insert({ blocker_id: blocker.id, blocked_id: blocker.id });
      expect(self?.code).toBe(CHECK_VIOLATED);

      // A block has nothing to change — it is its own key — so UPDATE is
      // revoked outright rather than left to be filtered to nothing. Refused
      // loudly, because a silent zero-row update is indistinguishable from a
      // successful one at the API boundary.
      const { error: edited } = await client
        .from("blocks")
        .update({ blocked_id: blocker.id })
        .eq("blocker_id", blocker.id);
      expect(edited?.code).toBe(RLS_DENIED);

      // None of those refusals left anything behind: one block, the one that
      // was sanctioned.
      expect(await blocksMadeBy(blocker.id)).toHaveLength(1);

      // Undoing it takes the row away — the door left unwelded for an unblock
      // UI that the MVP doesn't ship.
      const { error: undone } = await client
        .from("blocks")
        .delete()
        .eq("blocked_id", blocked.id);
      expect(undone).toBeNull();
      expect(await blocksMadeBy(blocker.id)).toEqual([]);
    } finally {
      await deleteUser(blocker.id);
      await deleteUser(blocked.id);
    }
  });

  test("shows the blocked athlete and everyone else nothing at all", async () => {
    // User story 20, asserted as an absence at the only place a trace could
    // leak: the table itself. Note the shape of the refusal — an empty result,
    // not an error. `reports` revokes SELECT so a client fails loudly, because
    // there "no rows" would be a lie about a row that exists; here silence IS
    // the feature, and it has to be the same silence a stranger gets.
    const blocker = await seedAthlete("Carmen Silenciosa");
    const blocked = await seedAthlete("Diego Ignorante");
    const stranger = await seedAthlete("Eva Ajena");
    try {
      await blockAthlete(blocker, blocked);

      for (const outsider of [blocked, stranger]) {
        const client = await signedInClient(outsider);

        const { data, error } = await client.from("blocks").select("*");
        expect(error).toBeNull();
        expect(data).toEqual([]);

        // Not even by asking about the pair directly — filtering is the
        // client's, the policy's answer is the same either way.
        const { data: probed, error: probeError } = await client
          .from("blocks")
          .select("*")
          .eq("blocker_id", blocker.id);
        expect(probeError).toBeNull();
        expect(probed).toEqual([]);

        // And they cannot undo someone else's block: the delete matches no row
        // they can see, which is no row at all. Silent, deliberately — an error
        // here would be the notification the whole design refuses to send.
        const { error: undo } = await client
          .from("blocks")
          .delete()
          .eq("blocker_id", blocker.id);
        expect(undo).toBeNull();
        expect(await blockExists(blocker.id, blocked.id)).toBe(true);
      }

      // What the blocked athlete CAN do is block back, and that is a second,
      // separate row: the pair is directed, and one row already means mutual
      // invisibility. Two rows just mean both of them decided it.
      const { error: reciprocal } = await (await signedInClient(blocked))
        .from("blocks")
        .insert({ blocker_id: blocked.id, blocked_id: blocker.id });
      expect(reciprocal).toBeNull();
      expect(await blockExists(blocked.id, blocker.id)).toBe(true);
      expect(await blockExists(blocker.id, blocked.id)).toBe(true);
    } finally {
      await deleteUser(blocker.id);
      await deleteUser(blocked.id);
      await deleteUser(stranger.id);
    }
  });
});

// No `test.use({ locale })` here, unlike the specs that read Spanish copy: these
// two drive the deletion ceremony by test id and assert only where it lands, and
// the contexts are made by hand anyway (`deleteAccountFromPerfil`), which a
// fixture-level locale would not reach.
test.describe("what a block leaves behind", () => {
  skipWithoutLiveAuth();

  test("dies with the blocker's account, through the real deletion flow", async ({
    browser,
  }) => {
    // ADR 0004's DEFAULT, and the deliberate opposite of the carve-out
    // `reports` and `bans` take: a block is personal preference, not moderation
    // evidence, so there is nothing here that has to outlive the person who
    // decided it. Note the absence of any cleanup below — deleting the fixture
    // users is the cleanup, which is exactly the property under test.
    const blocker = await seedAthlete("Fabiola Marchada");
    const blocked = await seedAthlete("Gonzalo Restante");
    try {
      await blockAthlete(blocker, blocked);
      expect(await blockExists(blocker.id, blocked.id)).toBe(true);

      await deleteAccountFromPerfil(browser, blocker);

      expect(await blockExists(blocker.id, blocked.id)).toBe(false);
      // The other athlete is untouched: a block leaving is not a person leaving.
      const { data: survivor } = await serviceClient()
        .from("profiles")
        .select("id")
        .eq("id", blocked.id);
      expect(survivor).toHaveLength(1);
    } finally {
      await deleteUserIfPresent(blocker.id);
      await deleteUser(blocked.id);
    }
  });

  test("dies with the blocked athlete's account too, through the real deletion flow", async ({
    browser,
  }) => {
    // The other direction of the same cascade, and the one that is easy to get
    // wrong: the row is keyed by the blocker, so nothing about it belongs to the
    // person it names — but they are still an account it points at, and their
    // deletion has to carry it away. Otherwise the blocker's list keeps a
    // dangling id of somebody who left, and a deck query filtering on it would
    // be filtering on a ghost.
    const blocker = await seedAthlete("Hilda Permanente");
    const blocked = await seedAthlete("Ivan Marchado");
    try {
      await blockAthlete(blocker, blocked);
      expect(await blockExists(blocker.id, blocked.id)).toBe(true);

      await deleteAccountFromPerfil(browser, blocked);

      expect(await blocksMadeBy(blocker.id)).toEqual([]);
    } finally {
      await deleteUser(blocker.id);
      await deleteUserIfPresent(blocked.id);
    }
  });
});
