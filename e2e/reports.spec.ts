import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
  createUser,
  deleteUser,
  deleteUserIfPresent,
  expect,
  grantAdmin,
  mintSession,
  type MintedUser,
  revokeAdmin,
  seedProfile,
  serviceClient,
  signedInClient,
  skipWithoutLiveAuth,
  test,
} from "./support/auth";
import { QUEUE_PAGE_SIZE, REPORT_REASON_LABELS } from "@/lib/admin/panel";
import {
  fileReport,
  parseReportSubmission,
  REPORT_REASONS,
  type ReportReason,
} from "@/lib/moderation/reports";

/**
 * Reports end to end (issue #60, spec #57): an athlete's flag on another athlete,
 * and the Reportes queue the Admin works it off in. Driven against the real
 * `mipin-test` project, because almost every guarantee here is the database's —
 * who may insert, who may read, what survives a deleted account.
 *
 * The reporter's half has no button yet: the athlete-facing affordance lands with
 * cluster 6's Matches tab, since before swipe no athlete ever sees another (spec
 * #57). So a Report is filed here through `fileReport` with the reporter's own
 * signed-in client — the exact call the server action makes, over the exact JWT it
 * makes it with; only `cookies()` is missing. The Admin's half is driven as real
 * pages, and the reported athlete's half is asserted in their own browser, where
 * the whole point is that nothing appears.
 */

/**
 * The Postgres error codes the table answers a client with. Asserted rather than
 * "some error happened", so a refusal can't be satisfied by an unrelated failure —
 * a typo'd column would fail every `not.toBeNull()` check just as convincingly.
 *   - 42501: insufficient privilege — both the RLS policy's refusal and the
 *     table-level REVOKE's;
 *   - 23514: a CHECK constraint;
 *   - P0001: a `raise exception` from the snapshot trigger.
 */
const RLS_DENIED = "42501";
const CHECK_VIOLATED = "23514";
const TRIGGER_REFUSED = "P0001";

/** A Report as it stands in the table, read past RLS with the service role. */
async function reportRows(targetId: string) {
  const { data, error } = await serviceClient()
    .from("reports")
    .select("*")
    .eq("target_id", targetId);
  if (error) throw error;
  return data ?? [];
}

/**
 * Take this test's Reports off the table.
 *
 * The one piece of cleanup no other spec in this repo needs, and the same fact
 * that makes it necessary is the feature: Reports SURVIVE the deletion of the
 * people named in them (ADR 0004), so `deleteUser` does not carry them away as it
 * carries every other fixture row. A spec that files one and walks away leaves it
 * open in the Admin's queue for every run that follows, until the queue outgrows
 * its page. Called BEFORE the users are deleted, while `target_id` still points
 * at them; `purgeReport` is the same tidy-up for a Report whose people are
 * already gone.
 */
async function purgeReportsAbout(...targetIds: string[]): Promise<void> {
  const { error } = await serviceClient()
    .from("reports")
    .delete()
    .in("target_id", targetIds);
  if (error) throw error;
}

async function purgeReport(id: string): Promise<void> {
  const { error } = await serviceClient().from("reports").delete().eq("id", id);
  if (error) throw error;
}

/** An Onboarded athlete with a name of their own, so snapshots are visibly theirs. */
async function seedAthlete(displayName: string): Promise<MintedUser> {
  const user = await createUser();
  await seedProfile(user.id);
  const { error } = await serviceClient()
    .from("profiles")
    .update({ display_name: displayName })
    .eq("id", user.id);
  if (error) throw error;
  return user;
}

/**
 * File a Report the way the server action will, and hand back the row it made —
 * the id, because that is how the Panel's items are addressed, and the stored
 * date, because that is what the page must render.
 */
async function reportAthlete(
  reporter: MintedUser,
  target: MintedUser,
  reason: ReportReason,
): Promise<{ id: string; created_at: string }> {
  const client = await signedInClient(reporter);
  expect(await fileReport(client, reporter.id, { targetId: target.id, reason }))
    .toBe("submitted");

  const [row] = await reportRows(target.id);
  return { id: row.id, created_at: row.created_at };
}

/** An Admin with a session in `page` — the operator the Panel is for. */
async function signInAsAdmin(page: Page, user: MintedUser): Promise<void> {
  await seedProfile(user.id);
  await grantAdmin(user.id);
  await mintSession(page, user);
}

/** The ids of the queue's items, in rendered order. */
async function queuedReportIds(page: Page): Promise<(string | null)[]> {
  return page
    .locator('[data-testid="admin-report-item"]')
    .evaluateAll((items) =>
      items.map((item) => item.getAttribute("data-report")),
    );
}

/** One queue item, by which Report it is. */
function reportItem(page: Page, id: string) {
  return page.locator(`[data-testid="admin-report-item"][data-report="${id}"]`);
}

test.describe("the four canned reasons", () => {
  test("are exactly the ones the table accepts, in order", () => {
    // Two sources of truth by necessity — a CHECK constraint can't import a
    // TypeScript array, and a pushed migration is append-only (ADR 0001), so
    // nothing regenerates it. This is what keeps them honest, the same guard
    // e2e/profiles-schema.spec.ts puts on the delegation and sport lists. If the
    // reasons change, a NEW migration must widen the constraint.
    const dir = join(process.cwd(), "supabase", "migrations");
    const file = readdirSync(dir)
      .filter((name) => name.endsWith("_reports.sql"))
      .sort()
      .at(-1);
    expect(file, "a *_reports.sql migration exists").toBeTruthy();

    const sql = readFileSync(join(dir, file!), "utf8");
    const match = /\breason in \(([\s\S]*?)\)/.exec(sql);
    expect(match, "the reason CHECK list is present").toBeTruthy();
    const constrained = [...match![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

    expect(constrained).toEqual([...REPORT_REASONS]);
  });

  test("are the only thing a submission may carry besides its target", () => {
    // The server action never trusts the form: a tampered or JS-off submission
    // fails here exactly as an empty one does, which is what keeps free text out
    // of a canned-reason feature in either language.
    const submission = (fields: Record<string, string>) => {
      const formData = new FormData();
      for (const [key, value] of Object.entries(fields)) {
        formData.set(key, value);
      }
      return parseReportSubmission(formData);
    };

    for (const reason of REPORT_REASONS) {
      expect(submission({ targetId: "some-athlete", reason })).toEqual({
        ok: true,
        values: { targetId: "some-athlete", reason },
      });
    }

    expect(submission({ targetId: "some-athlete", reason: "porque sí" })).toEqual({
      ok: false,
    });
    expect(submission({ targetId: "some-athlete" })).toEqual({ ok: false });
    expect(submission({ reason: "harassment" })).toEqual({ ok: false });
    expect(submission({ targetId: "  ", reason: "harassment" })).toEqual({
      ok: false,
    });

    // Surrounding space is the form's, not the athlete's: trimmed on the way
    // through rather than passed on to be rejected by the database as a
    // malformed id.
    expect(
      submission({ targetId: " some-athlete ", reason: "harassment" }),
    ).toEqual({
      ok: true,
      values: { targetId: "some-athlete", reason: "harassment" },
    });
  });
});

test.describe("filing a report", () => {
  skipWithoutLiveAuth();

  test("records it under the caller, and refuses rather than throws when it can't", async () => {
    // `fileReport` is the whole of the server action's data work, over the
    // reporter's own JWT — so the RLS policy is what pins the reporter, and the
    // reporter id is a separate argument from the submission precisely because a
    // form must never be able to supply it.
    const reporter = await seedAthlete("Elena Denunciante");
    const target = await seedAthlete("Fabio Denunciado");
    const stranger = await createUser();
    try {
      const client = await signedInClient(reporter);

      expect(
        await fileReport(client, reporter.id, {
          targetId: target.id,
          reason: "inappropriate-content",
        }),
      ).toBe("submitted");

      const [row] = await reportRows(target.id);
      expect(row).toMatchObject({
        reporter_id: reporter.id,
        reporter_name: "Elena Denunciante",
        target_id: target.id,
        target_name: "Fabio Denunciado",
        reason: "inappropriate-content",
        status: "open",
      });

      // A target who isn't an athlete — deleted between the render and the tap,
      // or never onboarded — is refused as a value, not as an exception: a report
      // that didn't record must not put a stack trace on the reporter's screen.
      expect(
        await fileReport(client, reporter.id, {
          targetId: stranger.id,
          reason: "other",
        }),
      ).toBe("refused");
    } finally {
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
      await deleteUser(stranger.id);
    }
  });
});

test.describe("the reports table at the API boundary", () => {
  skipWithoutLiveAuth();

  test("a client may file a report naming itself, and do nothing else at all", async () => {
    // The whole client-facing surface of moderation evidence: one INSERT. Every
    // other verb is refused outright rather than filtered to nothing, so a
    // reporter has no feedback loop, a reported user has no signal, and nobody can
    // edit or erase the record (spec #57 user stories 13, 14, 18).
    const reporter = await seedAthlete("Ana Reportera");
    const target = await seedAthlete("Beto Reportado");
    try {
      const client = await signedInClient(reporter);

      // The sanctioned insert: the caller names themselves as the reporter.
      const { error: filed } = await client
        .from("reports")
        .insert({
          reporter_id: reporter.id,
          target_id: target.id,
          reason: "harassment",
        });
      expect(filed).toBeNull();

      // Naming someone else as the reporter is refused by the RLS policy: the
      // acting user is always the reporter, and that is the database's rule, not
      // the action's.
      const { error: impersonated } = await client
        .from("reports")
        .insert({
          reporter_id: target.id,
          target_id: reporter.id,
          reason: "harassment",
        });
      expect(impersonated?.code).toBe(RLS_DENIED);

      // Reading is refused — for the reporter about their own report as much as
      // for anyone about anyone's. Refused, note, not filtered to nothing: an
      // empty result would be indistinguishable from "no reports exist".
      for (const reader of [client, await signedInClient(target)]) {
        const { error: read } = await reader.from("reports").select("*");
        expect(read?.code).toBe(RLS_DENIED);
      }

      // So is rewriting or deleting the evidence.
      const { error: updated } = await client
        .from("reports")
        .update({ status: "dismissed" })
        .eq("target_id", target.id);
      expect(updated?.code).toBe(RLS_DENIED);

      const { error: deleted } = await client
        .from("reports")
        .delete()
        .eq("target_id", target.id);
      expect(deleted?.code).toBe(RLS_DENIED);

      // Exactly one report exists, and it is the sanctioned one — none of the
      // refusals above left a row behind.
      const rows = await reportRows(target.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        reporter_id: reporter.id,
        target_id: target.id,
        reason: "harassment",
        status: "open",
        resolved_at: null,
      });
    } finally {
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
    }
  });

  test("the row's evidence is the database's own, not the reporter's account of it", async () => {
    // A Report carries two facts from the caller — who and why — and nothing else.
    // The names, the opening status and the date are stamped server-side, so a
    // hand-made POST cannot dress a real athlete in a name they never had, inject
    // a row pre-marked 'actioned', or backdate itself to the top of the queue.
    const reporter = await seedAthlete("Carla Verdadera");
    const target = await seedAthlete("Dario Verdadero");
    const stranger = await createUser();
    try {
      const client = await signedInClient(reporter);
      const filedAfter = new Date();

      const { error } = await client.from("reports").insert({
        reporter_id: reporter.id,
        target_id: target.id,
        reason: "fake-scam",
        reporter_name: "Nombre Inventado",
        target_name: "Otro Inventado",
        status: "actioned",
        resolved_at: new Date(0).toISOString(),
        created_at: new Date("2099-01-01").toISOString(),
      });
      expect(error).toBeNull();

      const [row] = await reportRows(target.id);
      expect(row.reporter_name).toBe("Carla Verdadera");
      expect(row.target_name).toBe("Dario Verdadero");
      expect(row.status).toBe("open");
      expect(row.resolved_at).toBeNull();
      expect(new Date(row.created_at).getTime()).toBeGreaterThanOrEqual(
        filedAfter.getTime() - 1000,
      );

      // Reporting yourself is not a thing, and neither is reporting an account
      // that is not an athlete — a target with no profile has nothing to snapshot.
      const { error: self } = await client.from("reports").insert({
        reporter_id: reporter.id,
        target_id: reporter.id,
        reason: "other",
      });
      expect(self?.code).toBe(CHECK_VIOLATED);

      const { error: ghost } = await client.from("reports").insert({
        reporter_id: reporter.id,
        target_id: stranger.id,
        reason: "other",
      });
      expect(ghost?.code).toBe(TRIGGER_REFUSED);

      // And a reason outside the four canned ones never lands.
      const { error: freeText } = await client.from("reports").insert({
        reporter_id: reporter.id,
        target_id: target.id,
        reason: "porque sí",
      });
      expect(freeText?.code).toBe(CHECK_VIOLATED);

      expect(await reportRows(target.id)).toHaveLength(1);
    } finally {
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
      await deleteUser(stranger.id);
    }
  });
});

test.describe("the Reportes queue", () => {
  skipWithoutLiveAuth();
  test.use({ locale: "es-DO" });

  test("shows open reports newest-first, with who reported whom, why and when", async ({
    page,
  }) => {
    // The Admin's read of the queue: the four facts of user story 15, in the
    // order that puts fresh problems first. The queue is GLOBAL, so every
    // assertion below is either about a row this test filed or a
    // self-consistency check of one rendered page — specs running alongside put
    // their own reports in the same list.
    const reporter = await seedAthlete("Gabriela Testigo");
    const first = await seedAthlete("Hugo Primero");
    const second = await seedAthlete("Ines Segunda");
    const operator = await createUser();
    try {
      // In this order, deliberately: `second` is the fresher complaint.
      const older = await reportAthlete(reporter, first, "fake-scam");
      const newer = await reportAthlete(reporter, second, "harassment");

      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");

      const item = reportItem(page, older.id);
      await expect(item).toBeVisible();
      await expect(item).toContainText("Gabriela Testigo");
      await expect(item).toContainText("Hugo Primero");
      await expect(item).toContainText(REPORT_REASON_LABELS["fake-scam"]);
      // The date is the row's own, machine-readable beside the words: the
      // rendered text is Spanish and time-zoned, but this is the fact under it.
      await expect(item.getByTestId("admin-report-date")).toHaveAttribute(
        "datetime",
        older.created_at,
      );

      // Newest-first, asserted relatively — other specs' reports may sit
      // anywhere between these two.
      const ids = await queuedReportIds(page);
      expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));

      // The tab's count is the number of open reports — the queue this very page
      // is showing. Asserted against the rendered list rather than a fixed number,
      // because other specs' reports share the queue; the two are the same number
      // only while it fits on one page, which the assertion inside states rather
      // than assumes.
      //
      // Re-rendered until they agree, because the layout's count and the page's
      // list are two round trips within one render: a report filed by a spec
      // running alongside can land between them and leave the pair momentarily
      // off by one. The property is "at rest, the count is the queue's length",
      // and that is what this waits for.
      await expect
        .poll(
          async () => {
            await page.reload();
            const queued = (await queuedReportIds(page)).length;
            expect(queued).toBeLessThan(QUEUE_PAGE_SIZE);
            const shown = await page
              .getByTestId("admin-tab-count-reportes")
              .innerText();
            return Number(shown) - queued;
          },
          {
            message: "the tab's count never settled on the queue it was showing",
          },
        )
        .toBe(0);
    } finally {
      await purgeReportsAbout(first.id, second.id);
      await deleteUser(reporter.id);
      await deleteUser(first.id);
      await deleteUser(second.id);
      await deleteUser(operator.id);
    }
  });

  test("Descartar takes a report out of the queue and leaves it on the record", async ({
    page,
  }) => {
    const reporter = await seedAthlete("Julia Molesta");
    const target = await seedAthlete("Kevin Ruidoso");
    const operator = await createUser();
    try {
      const report = await reportAthlete(reporter, target, "other");

      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      const item = reportItem(page, report.id);
      await expect(item).toBeVisible();

      await item.getByTestId("admin-report-dismiss").click();

      // Out of the queue. Whether the tab's number tracks it is asserted where it
      // can be pinned down — above, against a settled queue; here, other specs are
      // filing and dismissing alongside, so an exact arithmetic on a shared
      // counter would be a coin toss.
      await expect(item).toHaveCount(0);

      // Still on the record, dated — "noise leaves the queue while remaining on
      // record" (spec #57 user story 16). Nothing else about it moved.
      const [row] = await reportRows(target.id);
      expect(row).toMatchObject({
        id: report.id,
        status: "dismissed",
        reporter_name: "Julia Molesta",
        target_name: "Kevin Ruidoso",
        reason: "other",
      });
      expect(row.resolved_at).not.toBeNull();
    } finally {
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
      await deleteUser(operator.id);
    }
  });

  test("a report resolved while the Admin was looking at it is not resolved twice", async ({
    page,
  }) => {
    // Two tabs, or two moderators one day: the queue on screen is a snapshot, and
    // the act must apply to a Report that is still open or to nothing at all —
    // never re-stamp a resolution date over the one that recorded what happened.
    const reporter = await seedAthlete("Lucia Doble");
    const target = await seedAthlete("Mario Doble");
    const operator = await createUser();
    const svc = serviceClient();
    try {
      const report = await reportAthlete(reporter, target, "harassment");

      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      const item = reportItem(page, report.id);
      await expect(item).toBeVisible();

      // Resolved out from under the open page, as the other tab would.
      const resolvedAt = "2026-07-25T12:00:00+00:00";
      const { error } = await svc
        .from("reports")
        .update({ status: "actioned", resolved_at: resolvedAt })
        .eq("id", report.id);
      expect(error).toBeNull();

      await item.getByTestId("admin-report-dismiss").click();

      // The Admin is told nothing was applied, and the record is untouched.
      await expect(page.getByTestId("admin-report-notice")).toBeVisible();
      const [row] = await reportRows(target.id);
      expect(row.status).toBe("actioned");
      expect(new Date(row.resolved_at).toISOString()).toBe(
        new Date(resolvedAt).toISOString(),
      );
    } finally {
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
      await deleteUser(operator.id);
    }
  });

  test("Descartar stops working once the admins row is gone, even from an open queue", async ({
    page,
  }) => {
    // The gate on the ACTION, not just on the page (ADR 0006): a Server Action
    // runs no layout, so it re-checks privilege itself. Revoking the row while the
    // queue is open is the only way to drive a real, correctly-formed moderation
    // POST from a browser that is no longer an Admin's.
    const reporter = await seedAthlete("Nadia Revocada");
    const target = await seedAthlete("Omar Intacto");
    const operator = await createUser();
    try {
      const report = await reportAthlete(reporter, target, "fake-scam");

      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      const item = reportItem(page, report.id);
      await expect(item).toBeVisible();

      await revokeAdmin(operator.id);
      await item.getByTestId("admin-report-dismiss").click();

      // Bounced into the app, with the Report exactly as it was.
      await expect(page).toHaveURL(/\/pines/);
      const [row] = await reportRows(target.id);
      expect(row.status).toBe("open");
      expect(row.resolved_at).toBeNull();
    } finally {
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
      await deleteUser(operator.id);
    }
  });
});

test.describe("what a report leaves behind, and what it never shows", () => {
  skipWithoutLiveAuth();
  test.use({ locale: "es-DO" });

  test("outlives both the reporter and the target, under the names it was filed with", async ({
    page,
    browser,
  }) => {
    // ADR 0004's carve-out, proven through the real deletion ceremony rather than
    // a SQL delete: moderation evidence must not be erasable by its own subject,
    // so the one thing an athlete CAN do about a report against them — leave — has
    // to leave it standing.
    const reporter = await seedAthlete("Paula Borrada");
    const target = await seedAthlete("Quique Borrado");
    const operator = await createUser();
    let report: { id: string; created_at: string } | undefined;
    try {
      report = await reportAthlete(reporter, target, "harassment");

      // Both of them delete their accounts from Perfil, the way an athlete does.
      for (const user of [reporter, target]) {
        const context = await browser.newContext();
        const userPage = await context.newPage();
        await mintSession(userPage, user);
        await userPage.goto("/perfil");
        await userPage.getByTestId("delete-account-start").click();
        await userPage.getByTestId("delete-account-confirm").click();
        await expect(userPage).toHaveURL(/localhost:\d+\/$/);
        await context.close();
      }

      // The row stands, with both foreign keys nulled and nothing left to
      // identify either person by — except the names it was filed under, which is
      // the entire point of snapshotting them.
      const { data: row } = await serviceClient()
        .from("reports")
        .select("*")
        .eq("id", report.id)
        .single();
      expect(row).toMatchObject({
        reporter_id: null,
        target_id: null,
        reporter_name: "Paula Borrada",
        target_name: "Quique Borrado",
        reason: "harassment",
        status: "open",
      });

      // And it is still the Admin's to deal with: deleting the account closes no
      // complaint.
      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      const item = reportItem(page, report.id);
      await expect(item).toBeVisible();
      await expect(item).toContainText("Paula Borrada");
      await expect(item).toContainText("Quique Borrado");
    } finally {
      if (report) await purgeReport(report.id);
      await deleteUserIfPresent(reporter.id);
      await deleteUserIfPresent(target.id);
      await deleteUser(operator.id);
    }
  });

  test("shows the reported athlete nothing at all", async ({ page }) => {
    // User story 14, asserted as an absence: being reported must change nothing a
    // target can see, or a report becomes a weapon. Their own screens are compared
    // before and after, word for word — an added badge, notice or count would move
    // the text.
    const reporter = await seedAthlete("Rosa Discreta");
    const target = await seedAthlete("Sergio Ajeno");
    try {
      await mintSession(page, target);

      const surfaces = ["/pines", "/intercambios", "/matches", "/perfil"];
      const before = new Map<string, string>();
      for (const path of surfaces) {
        await page.goto(path);
        before.set(path, await page.locator("body").innerText());
      }

      await reportAthlete(reporter, target, "fake-scam");

      for (const path of surfaces) {
        await page.goto(path);
        expect(await page.locator("body").innerText()).toBe(before.get(path));
      }

      // Nor can they find it by asking the database directly, which is the only
      // other place it exists.
      const targetClient = await signedInClient(target);
      const { error } = await targetClient.from("reports").select("*");
      expect(error?.code).toBe(RLS_DENIED);
    } finally {
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
    }
  });
});
