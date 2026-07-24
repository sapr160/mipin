import {
  createUser,
  deleteUser,
  expect,
  mintSession,
  seedProfile,
  serviceClient,
  signedInClient,
  skipWithoutLiveAuth,
  test,
} from "./support/auth";

/**
 * Tab-badge persistence (issue #38, spec #29 / domain "Tab badge"): opening the
 * Intercambios or Matches Tab stamps that Tab's `*_seen_at` column on the
 * athlete's private profile row, which is what clusters 4 and 6 will count
 * unread events against.
 *
 * Asserted end to end against the real `mipin-test` project — the browser opens
 * the Tab, the service role reads the row back — so the registry seam, the server
 * action, and `mark_tab_seen`'s RLS scoping all run for real. The stub
 * count-fetchers still return 0, so no badge is involved here; the
 * `window.__mipinTabBadges` injection seam keeps covering the badge UI in
 * tab-badge.spec.ts.
 *
 * Gated behind RUN_DB_CONNECTIVITY=1 like the other live-DB specs, and requires
 * the tab-seen migration applied to mipin-test (`npm run db:push`).
 */
test.describe("Tab-badge mark-seen persistence", () => {
  skipWithoutLiveAuth();
  test.use({ locale: "es-DO" });

  type SeenAt = { intercambios_seen_at: string; matches_seen_at: string };

  /** The two seen-at timestamps on a user's private row, read past RLS. */
  async function seenAt(userId: string): Promise<SeenAt> {
    const { data, error } = await serviceClient()
      .from("profiles_private")
      .select("intercambios_seen_at, matches_seen_at")
      .eq("id", userId)
      .single();
    if (error) throw error;
    return data as SeenAt;
  }

  test("opening a badged Tab stamps that Tab's column and no other", async ({
    page,
  }) => {
    const user = await createUser();
    try {
      await seedProfile(user.id);
      // Both columns start at profile-creation time, so a new athlete has
      // nothing unread; every assertion below is "moved on from this".
      const seeded = await seenAt(user.id);
      await mintSession(page, user);

      await page.goto("/intercambios");

      // Opening Intercambios advances only its own column...
      await expect
        .poll(async () => (await seenAt(user.id)).intercambios_seen_at)
        .not.toBe(seeded.intercambios_seen_at);
      const afterIntercambios = await seenAt(user.id);
      expect(afterIntercambios.matches_seen_at).toBe(seeded.matches_seen_at);

      // ...and opening Matches from the tab bar advances only that one.
      await page.getByRole("link", { name: /Matches/ }).click();
      await expect(page).toHaveURL(/\/matches$/);

      await expect
        .poll(async () => (await seenAt(user.id)).matches_seen_at)
        .not.toBe(seeded.matches_seen_at);
      expect((await seenAt(user.id)).intercambios_seen_at).toBe(
        afterIntercambios.intercambios_seen_at,
      );
    } finally {
      await deleteUser(user.id);
    }
  });

  test("opening an unbadged Tab stamps nothing", async ({ page }) => {
    const user = await createUser();
    try {
      await seedProfile(user.id);
      const seeded = await seenAt(user.id);
      await mintSession(page, user);

      // Pines and Perfil register no mark-seen — they carry no badge. Visit both,
      // then open Intercambios and wait for ITS stamp: by the time that write has
      // landed, any write the two unbadged Tabs might have made would have too.
      await page.goto("/pines");
      await page.getByRole("link", { name: /Perfil/ }).click();
      await expect(page).toHaveURL(/\/perfil$/);
      await page.getByRole("link", { name: /Intercambios/ }).click();

      await expect
        .poll(async () => (await seenAt(user.id)).intercambios_seen_at)
        .not.toBe(seeded.intercambios_seen_at);
      expect((await seenAt(user.id)).matches_seen_at).toBe(
        seeded.matches_seen_at,
      );
    } finally {
      await deleteUser(user.id);
    }
  });

  test("mark_tab_seen stamps only the caller's own row, only for a badged Tab", async () => {
    const owner = await createUser();
    const other = await createUser();
    try {
      await seedProfile(owner.id);
      await seedProfile(other.id);
      const ownerSeeded = await seenAt(owner.id);
      const otherSeeded = await seenAt(other.id);

      // The RPC takes no user id: it writes the caller's row and nobody else's,
      // however it is called.
      const asOther = await signedInClient(other);
      const { error } = await asOther.rpc("mark_tab_seen", {
        p_tab: "intercambios",
      });
      expect(error).toBeNull();
      expect((await seenAt(other.id)).intercambios_seen_at).not.toBe(
        otherSeeded.intercambios_seen_at,
      );
      expect((await seenAt(owner.id)).intercambios_seen_at).toBe(
        ownerSeeded.intercambios_seen_at,
      );

      // A Tab with no badge — and so no column — is refused outright.
      const { error: refused } = await asOther.rpc("mark_tab_seen", {
        p_tab: "pines",
      });
      expect(refused).not.toBeNull();
    } finally {
      await deleteUser(owner.id);
      await deleteUser(other.id);
    }
  });
});
