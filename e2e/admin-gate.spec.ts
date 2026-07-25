import {
  createUser,
  deleteUser,
  expect,
  grantAdmin,
  mintSession,
  revokeAdmin,
  seedProfile,
  serviceClient,
  signedInClient,
  skipWithoutLiveAuth,
  test,
} from "./support/auth";

/**
 * The Admin gate and the Panel shell (issue #58, spec #57, ADR 0006). Privilege is
 * a row in `admins` and nothing else, so every assertion here is about that row:
 * without one you never see the Panel, with one you do, and no client JWT can
 * give itself one.
 *
 * The logged-out half needs no session and runs in the standing suite, like
 * `auth-gate.spec.ts`. Everything else needs the service role (to grant the row
 * exactly as the Supabase dashboard would) and is gated behind
 * RUN_DB_CONNECTIVITY=1, and requires the admins migration pushed to mipin-test.
 */

test.describe("the /admin gate, logged out", () => {
  test("an anonymous visitor is sent to sign-in", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/entrar/);
    await expect(
      page.getByRole("heading", { name: /Entra a mipin|Sign in to mipin/ }),
    ).toBeVisible();
  });
});

test.describe("the admin panel", () => {
  skipWithoutLiveAuth();
  // An English browser, deliberately: the panel is Spanish-only (spec #57 — no
  // translation effort on screens only the operator sees), so the Spanish copy
  // asserted below has to survive a reader whose app locale is English.
  test.use({ locale: "en-US" });

  test("an athlete without an admins row is bounced into the app", async ({
    page,
  }) => {
    const athlete = await createUser();
    try {
      await seedProfile(athlete.id);
      await mintSession(page, athlete);

      await page.goto("/admin");
      await expect(page).toHaveURL(/\/pines/);
      await expect(page.getByRole("heading", { name: "Pins" })).toBeVisible();
    } finally {
      await deleteUser(athlete.id);
    }
  });

  test("an admin sees the two-tab panel, and revoking the row closes it again", async ({
    page,
  }) => {
    const operator = await createUser();
    try {
      await seedProfile(operator.id);
      await grantAdmin(operator.id);
      await mintSession(page, operator);

      // The panel: Spanish-only copy in an English browser, both tabs with their
      // pending counts, and the Fotos tab as the panel's landing view.
      await page.goto("/admin");
      await expect(page).toHaveURL(/\/admin$/);
      await expect(page.getByTestId("admin-panel")).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Fotos", level: 1 }),
      ).toBeVisible();
      // Fotos counts real pending photos since issue #59, and the queue is
      // global — so this asserts that a count is rendered, not what it says;
      // what it counts belongs to admin-photo-queue.spec.ts. Reportes has no
      // source yet, so its zero is still a fact about the panel.
      await expect(page.getByTestId("admin-tab-count-fotos")).toHaveText(/^\d+$/);
      await expect(page.getByTestId("admin-tab-count-reportes")).toHaveText("0");

      // The other tab is reachable and is its own view.
      await page.getByTestId("admin-tab-reportes").click();
      await expect(page).toHaveURL(/\/admin\/reportes$/);
      await expect(
        page.getByRole("heading", { name: "Reportes", level: 1 }),
      ).toBeVisible();

      // The Panel is outside the Shell: the only nav on the page is the Panel's
      // own (no Shell tab bar), and the Shell never links back to it — the Panel
      // is invisible to everyone it doesn't concern.
      await expect(page.getByRole("navigation")).toHaveCount(1);
      await expect(
        page.getByRole("navigation", { name: "Secciones del panel" }),
      ).toBeVisible();
      await page.goto("/pines");
      await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);

      // Privilege is the row: take it away and the same session is bounced.
      await revokeAdmin(operator.id);
      await page.goto("/admin");
      await expect(page).toHaveURL(/\/pines/);
    } finally {
      await deleteUser(operator.id);
    }
  });

  test("no client JWT can write the admins table, and SELECT is self-only", async () => {
    // The API boundary behind the gate (ADR 0006): privilege must be
    // un-grantable from a browser, or the gate is theatre. RLS has no
    // INSERT/UPDATE/DELETE policy AND the table grants are revoked, so each verb
    // is refused outright (42501 — insufficient_privilege) rather than silently
    // filtered to zero rows. The code is asserted exactly so that a missing
    // table (PGRST205/42P01) can never pass as a denial.
    const operator = await createUser();
    const athlete = await createUser();
    const svc = serviceClient();
    try {
      await grantAdmin(operator.id);
      const operatorClient = await signedInClient(operator);
      const athleteClient = await signedInClient(athlete);

      // Self-promotion is refused, and no row appears.
      const { error: selfInsert } = await athleteClient
        .from("admins")
        .insert({ user_id: athlete.id });
      expect(selfInsert?.code).toBe("42501");

      // So is promoting anyone else, or stealing the operator's row.
      const { error: otherInsert } = await athleteClient
        .from("admins")
        .insert({ user_id: operator.id });
      expect(otherInsert?.code).toBe("42501");
      const { error: repoint } = await athleteClient
        .from("admins")
        .update({ user_id: athlete.id })
        .eq("user_id", operator.id);
      expect(repoint?.code).toBe("42501");

      // An admin's own JWT is no more privileged here: it cannot add a
      // moderator, nor delete the row that makes it one.
      const { error: adminInsert } = await operatorClient
        .from("admins")
        .insert({ user_id: athlete.id });
      expect(adminInsert?.code).toBe("42501");
      const { error: adminDelete } = await operatorClient
        .from("admins")
        .delete()
        .eq("user_id", operator.id);
      expect(adminDelete?.code).toBe("42501");

      // Of this test's two users, exactly one is an admin: the one the service
      // role granted. (Scoped to them — specs run in parallel, each with its own
      // fixture users, so the whole roster is not this test's business.)
      const { data: rows } = await svc
        .from("admins")
        .select("user_id")
        .in("user_id", [operator.id, athlete.id]);
      expect(rows?.map((r) => r.user_id)).toEqual([operator.id]);

      // SELECT is self-only: the operator's own client reads its row (this is
      // the read the gate makes), and the athlete sees an empty roster — no
      // error, just nothing, so admins can't be enumerated to be targeted.
      const { data: own, error: ownError } = await operatorClient
        .from("admins")
        .select("user_id");
      expect(ownError).toBeNull();
      expect(own).toEqual([{ user_id: operator.id }]);

      const { data: theirs, error: theirsError } = await athleteClient
        .from("admins")
        .select("user_id");
      expect(theirsError).toBeNull();
      expect(theirs).toEqual([]);
    } finally {
      await deleteUser(operator.id);
      await deleteUser(athlete.id);
    }
  });
});
