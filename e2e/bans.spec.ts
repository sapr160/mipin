import type { Page } from "@playwright/test";
import {
  createUser,
  deleteUser,
  deleteUserIfPresent,
  expect,
  mintSession,
  type MintedUser,
  revokeAdmin,
  seedAthlete,
  serviceClient,
  signedInClient,
  signInAsAdmin,
  skipWithoutLiveAuth,
  test,
} from "./support/auth";
import { CONTACT_EMAIL } from "@/lib/contact";
import { REPORT_REASON_LABELS } from "@/lib/admin/panel";

/**
 * Bans, the Suspension wall, and unban, end to end (issue #61, spec #57): the
 * Admin's hard removal of an athlete, what that athlete then sees, and how it is
 * undone. Driven against the real `mipin-test` project, because nearly every
 * guarantee here is the database's — who may read a ban, what survives a deleted
 * account, and why one account can never hold two active bans.
 *
 * Three vantage points, and the whole feature is the seam between them: the Admin
 * acts as real pages in the Panel, the banned athlete is asserted in their own
 * browser (where the point is that they see nothing but the wall), and the row
 * itself is read past RLS with the service role, which is the only reader there is.
 */

/** The Postgres code the table answers every client with: insufficient privilege. */
const RLS_DENIED = "42501";
/** The one-active-ban-per-user index refusing a second one. */
const UNIQUE_VIOLATED = "23505";
/** A `raise exception` from the snapshot trigger. */
const TRIGGER_REFUSED = "P0001";

/** The four Shell surfaces an athlete can reach, and a deep link into one. */
const SHELL_PATHS = [
  "/pines",
  "/intercambios",
  "/matches",
  "/perfil",
  "/perfil?confirmDelete=1",
];

/** The bans standing against a user, read past RLS with the service role. */
async function banRows(userId: string) {
  const { data, error } = await serviceClient()
    .from("bans")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

/**
 * Ban someone the way the Panel does, but without it — setup for the specs that
 * are about what a ban DOES rather than about applying one. Insert only: the name
 * snapshot and the dates are the database's.
 */
async function banUser(userId: string): Promise<string> {
  const { data, error } = await serviceClient()
    .from("bans")
    .insert({ user_id: userId })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

/**
 * Take this test's bans off the table.
 *
 * Necessary for the same reason `purgeReportsAbout` is, and it is the feature: a
 * ban SURVIVES the deletion of the person it names (ADR 0004), so `deleteUser`
 * does not carry it away as it carries every other fixture row. A spec that bans
 * and walks away leaves the athlete listed under "Expulsiones activas" for every
 * run that follows. Called BEFORE the users are deleted, while `user_id` still
 * points at them; `purgeBans` is the same tidy-up once they are gone.
 */
async function purgeBansFor(...userIds: string[]): Promise<void> {
  const { error } = await serviceClient()
    .from("bans")
    .delete()
    .in("user_id", userIds);
  if (error) throw error;
}

async function purgeBans(...ids: string[]): Promise<void> {
  const { error } = await serviceClient().from("bans").delete().in("id", ids);
  if (error) throw error;
}

async function purgeReportsAbout(...targetIds: string[]): Promise<void> {
  const { error } = await serviceClient()
    .from("reports")
    .delete()
    .in("target_id", targetIds);
  if (error) throw error;
}

/** One Report as it stands, read past RLS with the service role. */
async function reportRow(id: string) {
  const { data, error } = await serviceClient()
    .from("reports")
    .select("*")
    .eq("id", id)
    .single();
  if (error) throw error;
  return data;
}

/**
 * File a Report through the reporter's own client — the exact call the server
 * action makes, over the exact JWT it makes it with (see reports.spec.ts). Here it
 * is only setup: a Report is how the Panel reaches a ban.
 */
async function reportAthlete(
  reporter: MintedUser,
  target: MintedUser,
  reason: string,
): Promise<string> {
  const client = await signedInClient(reporter);
  const { error } = await client
    .from("reports")
    .insert({ reporter_id: reporter.id, target_id: target.id, reason });
  if (error) throw error;

  const { data } = await serviceClient()
    .from("reports")
    .select("id")
    .eq("target_id", target.id)
    .single();
  return data!.id;
}

/** One report row in the Panel's queue, by which Report it is. */
function reportItem(page: Page, id: string) {
  return page.locator(`[data-testid="admin-report-item"][data-report="${id}"]`);
}

/** One ban in the Panel's active-bans list, by which ban it is. */
function banItem(page: Page, id: string) {
  return page.locator(`[data-testid="admin-ban-item"][data-ban="${id}"]`);
}

test.describe("the bans table at the API boundary", () => {
  skipWithoutLiveAuth();

  test("is closed to every client, the banned athlete's own most of all", async () => {
    // `reports` grants clients one INSERT because athletes file reports. This
    // table grants nothing at all, so each verb is refused outright (42501) rather
    // than filtered to zero rows — the code is asserted exactly so that a missing
    // table (PGRST205/42P01) can never pass as a denial.
    const athlete = await seedAthlete("Ulises Sancionado");
    const other = await seedAthlete("Vera Curiosa");
    try {
      const banId = await banUser(athlete.id);
      const theirs = await signedInClient(athlete);
      const stranger = await signedInClient(other);

      // A banned athlete cannot read the ban against them — which is what keeps
      // the Admin's note admin-only — and no one else can enumerate who is out.
      for (const reader of [theirs, stranger]) {
        const { error } = await reader.from("bans").select("*");
        expect(error?.code).toBe(RLS_DENIED);
      }

      // Nor lift it, forge one, or erase the evidence.
      const { error: lifted } = await theirs
        .from("bans")
        .update({ lifted_at: new Date().toISOString() })
        .eq("id", banId);
      expect(lifted?.code).toBe(RLS_DENIED);

      const { error: erased } = await theirs
        .from("bans")
        .delete()
        .eq("id", banId);
      expect(erased?.code).toBe(RLS_DENIED);

      const { error: forged } = await stranger
        .from("bans")
        .insert({ user_id: other.id });
      expect(forged?.code).toBe(RLS_DENIED);

      // None of the refusals moved anything: the one ban is still the one the
      // service role wrote, still in force.
      const rows = await banRows(athlete.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: banId, lifted_at: null });
      expect(await banRows(other.id)).toHaveLength(0);
    } finally {
      await purgeBansFor(athlete.id, other.id);
      await deleteUser(athlete.id);
      await deleteUser(other.id);
    }
  });

  test("stamps its own evidence, and holds at most one active ban per athlete", async () => {
    // The row is the database's account of the ban, not the writer's: the name is
    // read from `profiles` at ban time, the dates are `now()`, and a ban cannot
    // arrive pre-lifted. Asserted against the SERVICE ROLE, deliberately — it is
    // the table's only writer, so a trusted caller getting it wrong is the only
    // way a bad row could ever exist.
    const athlete = await seedAthlete("Walter Verdadero");
    const stranger = await createUser();
    const svc = serviceClient();
    try {
      const bannedAfter = new Date();
      const { data: ban, error } = await svc
        .from("bans")
        .insert({
          user_id: athlete.id,
          user_name: "Nombre Inventado",
          note: "primera",
          created_at: new Date("2099-01-01").toISOString(),
          lifted_at: new Date("2000-01-01").toISOString(),
        })
        .select("*")
        .single();
      expect(error).toBeNull();
      expect(ban.user_name).toBe("Walter Verdadero");
      expect(ban.lifted_at).toBeNull();
      expect(new Date(ban.created_at).getTime()).toBeGreaterThanOrEqual(
        bannedAfter.getTime() - 1000,
      );

      // A second active ban on the same athlete is impossible.
      const { error: second } = await svc
        .from("bans")
        .insert({ user_id: athlete.id });
      expect(second?.code).toBe(UNIQUE_VIOLATED);

      // Lifting is stamped by the database's clock too, and a lifted ban is never
      // re-dated or put back into force — "lift = stamp, never delete".
      const { data: lifted, error: liftError } = await svc
        .from("bans")
        .update({ lifted_at: new Date("2000-01-01").toISOString() })
        .eq("id", ban.id)
        .select("lifted_at")
        .single();
      if (liftError) throw liftError;
      expect(new Date(lifted.lifted_at).getTime()).toBeGreaterThanOrEqual(
        new Date(ban.created_at).getTime(),
      );

      const { data: unlifted, error: unliftError } = await svc
        .from("bans")
        .update({ lifted_at: null })
        .eq("id", ban.id)
        .select("lifted_at")
        .single();
      if (unliftError) throw unliftError;
      expect(unlifted.lifted_at).toBe(lifted.lifted_at);

      // With the first ban lifted, the same athlete can be banned again — a
      // SECOND row, because this table is history and not a status flag.
      const { error: reban } = await svc
        .from("bans")
        .insert({ user_id: athlete.id, note: "segunda" });
      expect(reban).toBeNull();

      const rows = await banRows(athlete.id);
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.note)).toEqual(["primera", "segunda"]);
      expect(rows.filter((row) => row.lifted_at === null)).toHaveLength(1);

      // And a ban must name an athlete: an account with no profile has no name to
      // snapshot, which is also what refuses a ban on one just deleted.
      const { error: ghost } = await svc
        .from("bans")
        .insert({ user_id: stranger.id });
      expect(ghost?.code).toBe(TRIGGER_REFUSED);
    } finally {
      await purgeBansFor(athlete.id, stranger.id);
      await deleteUser(athlete.id);
      await deleteUser(stranger.id);
    }
  });
});

test.describe("the Suspension wall", () => {
  skipWithoutLiveAuth();

  test("is every logged-in surface a banned athlete has, in both languages", async ({
    browser,
  }) => {
    // Spec #57 user stories 22–23: the wall covers every page immediately, so a
    // stale tab or a deep link grants no partial access. Asserted over every Shell
    // route rather than over one, because the check is a single one in the layout
    // and the property being tested is precisely that this is enough.
    const athlete = await seedAthlete("Ximena Suspendida");
    try {
      await banUser(athlete.id);

      for (const [locale, title] of [
        ["es-DO", "Tu cuenta está suspendida"],
        ["en-US", "Your account is suspended"],
      ]) {
        const context = await browser.newContext({ locale });
        const page = await context.newPage();
        await mintSession(page, athlete);

        for (const path of SHELL_PATHS) {
          await page.goto(path);

          // The wall, in the athlete's own language — it is athlete-facing copy,
          // unlike the Panel that applied the ban.
          await expect(page.getByTestId("suspension-wall")).toBeVisible();
          await expect(
            page.getByRole("heading", { name: title, level: 1 }),
          ).toBeVisible();

          // With somewhere to appeal to: the same address the legal pages give.
          const appeal = page.getByTestId("suspension-appeal");
          await expect(appeal).toHaveText(CONTACT_EMAIL);
          await expect(appeal).toHaveAttribute(
            "href",
            `mailto:${CONTACT_EMAIL}`,
          );

          // And nothing else. Not the tab bar, not the tab they asked for, not the
          // profile they were about to delete — the wall replaces the Shell rather
          // than covering it, so there is no content behind it to leak.
          await expect(page.getByRole("navigation")).toHaveCount(0);
          await expect(page.getByTestId("profile-card")).toHaveCount(0);
          await expect(
            page.getByRole("heading", { name: /^(Pines|Pins)$/ }),
          ).toHaveCount(0);
          // The URL is untouched: the wall is rendered where they stood, not
          // redirected to, so there is no wall page to navigate away from.
          expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
            path,
          );
        }

        await context.close();
      }
    } finally {
      await purgeBansFor(athlete.id);
      await deleteUser(athlete.id);
    }
  });

  test("stops the athlete acting, not just browsing", async ({ page }) => {
    // The half a layout cannot cover: a Server Action runs no layout, and the wall
    // keeps the session alive on purpose, so a tab rendered BEFORE the ban still
    // holds live action ids. Without the actions re-checking, a banned athlete
    // goes on renaming themselves and pushing photos into the Admin's queue from
    // it — "no partial access" (spec #57 user story 23) is about POSTs too.
    const athlete = await seedAthlete("Zoe Insistente");
    try {
      await mintSession(page, athlete);

      // Perfil, rendered and usable — the ban lands only afterwards, which is
      // precisely the stale tab the wall alone cannot reach.
      await page.goto("/perfil");
      await expect(page.getByTestId("profile-name")).toHaveValue(
        "Zoe Insistente",
      );
      await banUser(athlete.id);

      // The edit submits into the wall, and changes nothing.
      await page.getByTestId("profile-name").fill("Nombre Nuevo");
      await page.getByTestId("profile-save").click();
      await expect(page.getByTestId("suspension-wall")).toBeVisible();
      await expect(page.getByTestId("profile-saved")).toHaveCount(0);

      const { data: profile } = await serviceClient()
        .from("profiles")
        .select("display_name, photo_state")
        .eq("id", athlete.id)
        .single();
      expect(profile!.display_name).toBe("Zoe Insistente");
      // And nothing of theirs reached the Admin's photo queue either — the same
      // gate stands in front of the upload.
      expect(profile!.photo_state).toBeNull();

      // `submitReport` refuses a banned athlete on the same rule, but it has no
      // button to press until cluster 6's Matches tab: nothing in the app calls
      // it yet, and a Server Action needs `cookies()` to be called at all. Left
      // to that cluster rather than asserted here through a stand-in that would
      // bypass the very check it claims to test — `fileReport` talks to PostgREST
      // directly, where RLS knows nothing about bans.
    } finally {
      await purgeBansFor(athlete.id);
      await deleteUser(athlete.id);
    }
  });

  test("lets the athlete delete their account, and the ban outlives them", async ({
    page,
  }) => {
    // ADR 0004's carve-out proven through the real self-serve deletion flow, from
    // the only screen a banned athlete can reach. Both halves matter: being banned
    // must not suspend the privacy policy's promise that an account can be deleted
    // from within the app, and deleting must not be a way to erase the evidence.
    const athlete = await seedAthlete("Yolanda Borrada");
    const operator = await createUser();
    let banId: string | undefined;
    try {
      banId = await banUser(athlete.id);
      await mintSession(page, athlete);

      await page.goto("/pines");
      await expect(page.getByTestId("suspension-wall")).toBeVisible();
      await page.getByTestId("delete-account-start").click();
      await expect(page.getByTestId("delete-account-warning")).toBeVisible();
      await page.getByTestId("delete-account-confirm").click();
      await expect(page).toHaveURL(/localhost:\d+\/$/);

      // The row stands, with the foreign key nulled and nothing left to identify
      // them by except the name they were banned under.
      const { data: row } = await serviceClient()
        .from("bans")
        .select("*")
        .eq("id", banId)
        .single();
      expect(row).toMatchObject({
        user_id: null,
        user_name: "Yolanda Borrada",
        lifted_at: null,
      });

      // Still listed for the Admin, and honestly: there is nobody left to
      // readmit, so the act is not offered.
      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      const item = banItem(page, banId);
      await expect(item).toBeVisible();
      await expect(item).toContainText("Yolanda Borrada");
      await expect(item.getByTestId("admin-ban-orphan")).toBeVisible();
      await expect(item.getByTestId("admin-ban-lift")).toHaveCount(0);
    } finally {
      if (banId) await purgeBans(banId);
      await deleteUserIfPresent(athlete.id);
      await deleteUser(operator.id);
    }
  });

  test("a LIFTED ban outlives the athlete too, still stamped with when it ended", async ({
    page,
  }) => {
    // The other half of #57's retention decision ("same for a lifted ban"), and
    // not the same test: a lifted ban has left the Panel's list, so nothing on
    // screen would notice if deletion quietly took it. It is history either way —
    // an athlete who was banned, appealed, was readmitted and then left still has
    // a record, which is what a second ban would be judged against.
    const athlete = await seedAthlete("Bruno Readmitido");
    let banId: string | undefined;
    try {
      banId = await banUser(athlete.id);
      const { error } = await serviceClient()
        .from("bans")
        .update({ lifted_at: new Date().toISOString() })
        .eq("id", banId);
      expect(error).toBeNull();

      const [before] = await banRows(athlete.id);
      expect(before.lifted_at).not.toBeNull();

      // Restored, so they delete their account from Perfil like anyone else.
      await mintSession(page, athlete);
      await page.goto("/perfil");
      await expect(page.getByTestId("suspension-wall")).toHaveCount(0);
      await page.getByTestId("delete-account-start").click();
      await page.getByTestId("delete-account-confirm").click();
      await expect(page).toHaveURL(/localhost:\d+\/$/);

      const { data: row } = await serviceClient()
        .from("bans")
        .select("*")
        .eq("id", banId)
        .single();
      expect(row).toMatchObject({
        user_id: null,
        user_name: "Bruno Readmitido",
      });
      expect(row!.lifted_at).toBe(before.lifted_at);
    } finally {
      if (banId) await purgeBans(banId);
      await deleteUserIfPresent(athlete.id);
    }
  });
});

test.describe("acting on a report", () => {
  skipWithoutLiveAuth();
  test.use({ locale: "es-DO" });

  test("Expulsar bans the athlete, marks the report actioned, and Readmitir puts them back", async ({
    page,
    browser,
  }) => {
    // The whole round trip of spec #57 user stories 17, 22 and 24, in the order it
    // happens: a complaint, a consequence, and an appeal honoured. The athlete's
    // half is asserted in their own browser, because "banned" and "restored" are
    // only true if that is what they see.
    const reporter = await seedAthlete("Ana Testigo");
    const target = await seedAthlete("Bruno Expulsado");
    const operator = await createUser();
    try {
      const reportId = await reportAthlete(reporter, target, "harassment");

      const athleteContext = await browser.newContext({ locale: "es-DO" });
      const athletePage = await athleteContext.newPage();
      await mintSession(athletePage, target);
      await athletePage.goto("/pines");
      await expect(athletePage.getByTestId("suspension-wall")).toHaveCount(0);

      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      await reportItem(page, reportId)
        .getByTestId("admin-report-ban-note")
        .fill("  Fotos de otra persona  ");
      await reportItem(page, reportId).getByTestId("admin-report-ban").click();

      // The report left the queue, marked actioned and dated — the audit trail
      // linking complaint to consequence.
      await expect(reportItem(page, reportId)).toHaveCount(0);
      const report = await reportRow(reportId);
      expect(report.status).toBe("actioned");
      expect(report.resolved_at).not.toBeNull();

      // The ban carries the name as it stood and the complaint it followed from.
      const [ban] = await banRows(target.id);
      expect(ban).toMatchObject({
        user_name: "Bruno Expulsado",
        lifted_at: null,
      });
      // The note keeps BOTH: the provenance the Panel always writes, so an appeal
      // months later can find the complaint, and the Admin's own trimmed words.
      expect(ban.note).toContain(reportId);
      expect(ban.note).toContain(REPORT_REASON_LABELS.harassment);
      expect(ban.note).toContain("Fotos de otra persona");
      expect(ban.note).not.toContain("  ");

      // The athlete's next request — the same session, the same open tab — is the
      // wall. Being banned is not being signed out.
      await athletePage.goto("/pines");
      await expect(athletePage.getByTestId("suspension-wall")).toBeVisible();

      // The Admin sees them under "Expulsiones activas" and readmits them.
      const item = banItem(page, ban.id);
      await expect(item).toBeVisible();
      await expect(item).toContainText("Bruno Expulsado");
      await item.getByTestId("admin-ban-lift").click();
      await expect(banItem(page, ban.id)).toHaveCount(0);

      // The row stayed, stamped with when they got back in.
      const [lifted] = await banRows(target.id);
      expect(lifted.id).toBe(ban.id);
      expect(lifted.lifted_at).not.toBeNull();

      // And the athlete is fully restored: the app, not the wall.
      await athletePage.goto("/pines");
      await expect(athletePage.getByTestId("suspension-wall")).toHaveCount(0);
      await expect(
        athletePage.getByRole("heading", { name: "Pines" }),
      ).toBeVisible();

      await athleteContext.close();
    } finally {
      await purgeBansFor(target.id);
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
      await deleteUser(operator.id);
    }
  });

  test("a second report about someone already out does not ban them twice", async ({
    page,
  }) => {
    // Two complaints about the same person is the ordinary case, and the second
    // one must not 500 on the unique index or write a duplicate. The Report is
    // still marked actioned — it did lead to this person being out.
    const reporter = await seedAthlete("Carla Segunda");
    const target = await seedAthlete("Diego Reincidente");
    const operator = await createUser();
    try {
      await banUser(target.id);
      const reportId = await reportAthlete(reporter, target, "fake-scam");

      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      await reportItem(page, reportId).getByTestId("admin-report-ban").click();

      await expect(page.getByTestId("admin-report-notice")).toBeVisible();
      await expect(reportItem(page, reportId)).toHaveCount(0);

      expect((await reportRow(reportId)).status).toBe("actioned");
      expect(await banRows(target.id)).toHaveLength(1);
    } finally {
      await purgeBansFor(target.id);
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
      await deleteUser(operator.id);
    }
  });

  test("bans nobody when the reported account is already gone", async ({
    page,
  }) => {
    // A Report outlives the people it names (ADR 0004), so the queue can hold one
    // whose target deleted their account. There is nothing to ban, and marking it
    // actioned would put a consequence that never happened on the audit trail — so
    // the Report stays open, for Descartar instead.
    const reporter = await seedAthlete("Elena Presente");
    const target = await seedAthlete("Fabio Ausente");
    const operator = await createUser();
    let reportId: string | undefined;
    try {
      reportId = await reportAthlete(reporter, target, "other");
      await deleteUser(target.id);

      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      await reportItem(page, reportId).getByTestId("admin-report-ban").click();

      await expect(page.getByTestId("admin-report-notice")).toBeVisible();
      await expect(reportItem(page, reportId)).toBeVisible();

      const report = await reportRow(reportId);
      expect(report.status).toBe("open");
      expect(report.resolved_at).toBeNull();

      // And nothing was written. Asserted by the name snapshot, since a ban on a
      // deleted account would have no user id to look it up by — which is exactly
      // the shape of row this must not create.
      const { data: written } = await serviceClient()
        .from("bans")
        .select("id")
        .eq("user_name", "Fabio Ausente");
      expect(written).toEqual([]);
    } finally {
      if (reportId) {
        const { error } = await serviceClient()
          .from("reports")
          .delete()
          .eq("id", reportId);
        if (error) throw error;
      }
      await deleteUser(reporter.id);
      await deleteUserIfPresent(target.id);
      await deleteUser(operator.id);
    }
  });

  test("neither act works once the admins row is gone, even from an open page", async ({
    page,
  }) => {
    // The gate on the ACTIONS, not just on the page (ADR 0006): a Server Action
    // runs no layout, so each re-checks privilege itself. Revoking the row while
    // the page is open is the only way to drive a real, correctly-formed
    // moderation POST from a browser that is no longer an Admin's — and both of
    // this cluster's acts, the one that bans and the one that restores, have to
    // fail it.
    const reporter = await seedAthlete("Gabriel Revocado");
    const target = await seedAthlete("Hilda Intacta");
    const other = await seedAthlete("Ivan Intocable");
    const operator = await createUser();
    try {
      const reportId = await reportAthlete(reporter, target, "fake-scam");
      const banId = await banUser(other.id);

      // Two tabs of the same browser, so both acts are armed on a rendered Panel
      // before privilege goes away — a second page cannot be opened afterwards,
      // since the gate on the PAGE would bounce it and never render the buttons.
      const liftPage = await page.context().newPage();
      await signInAsAdmin(page, operator);
      await page.goto("/admin/reportes");
      await liftPage.goto("/admin/reportes");
      await expect(reportItem(page, reportId)).toBeVisible();
      await expect(banItem(liftPage, banId)).toBeVisible();

      await revokeAdmin(operator.id);

      await reportItem(page, reportId).getByTestId("admin-report-ban").click();
      await expect(page).toHaveURL(/\/pines/);
      expect(await banRows(target.id)).toHaveLength(0);
      expect((await reportRow(reportId)).status).toBe("open");

      await banItem(liftPage, banId).getByTestId("admin-ban-lift").click();
      await expect(liftPage).toHaveURL(/\/pines/);
      const [untouched] = await banRows(other.id);
      expect(untouched.lifted_at).toBeNull();

      await liftPage.close();
    } finally {
      await purgeBansFor(other.id);
      await purgeReportsAbout(target.id);
      await deleteUser(reporter.id);
      await deleteUser(target.id);
      await deleteUser(other.id);
      await deleteUser(operator.id);
    }
  });
});
