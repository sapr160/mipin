import {
  createUser,
  deleteUserIfPresent,
  expect,
  mintSession,
  type MintedUser,
  seedProfile,
  serviceClient,
  skipWithoutLiveAuth,
  test,
} from "./support/auth";
import { PNG, pngUpload } from "./support/image";
import { PHOTO_BUCKET, profilePhotoPath } from "@/lib/auth/profile-photo";

/**
 * Self-serve account deletion (issue #37 / ADR 0004) end to end against the real
 * `mipin-test` project, because the promise being tested — deleting your account
 * and your data from inside the app (the privacy policy) — is a property of the
 * database and Storage, not of the page. The cascade, the Storage purge and the
 * invalidated session all run for real; gated behind RUN_DB_CONNECTIVITY=1 like
 * the other live-DB specs.
 */

/** The row a walled account leaves behind — it holds the minor's submitted DOB. */
const AGE_REJECTIONS = { table: "age_rejections", key: "user_id" } as const;

/**
 * Every table one account can populate ON ITS OWN, with the column that keys it —
 * all CASCADE per ADR 0004, so all of them must be empty afterwards.
 *
 * `blocks` cascades the same way and is deliberately not here: a block needs two
 * accounts, so both directions of its cascade are proven in e2e/blocks.spec.ts,
 * where the second athlete exists. `reports` and `bans` are absent for the
 * opposite reason — the carve-out means they SURVIVE, which their own specs
 * assert.
 */
const OWNED_TABLES = [
  { table: "profiles", key: "id" },
  { table: "profiles_private", key: "id" },
  AGE_REJECTIONS,
];

/** The rows one account owns in one of those tables, read past RLS. */
async function rowsIn(
  { table, key }: (typeof OWNED_TABLES)[number],
  userId: string,
) {
  return (
    (await serviceClient().from(table).select("*").eq(key, userId)).data ?? []
  );
}
test.describe("account deletion", () => {
  skipWithoutLiveAuth();
  test.use({ locale: "es-DO" });

  test("one confirmation deletes the account, signs the athlete out, and the Shell stops admitting them", async ({
    page,
  }) => {
    const user = await createUser();
    try {
      await seedProfile(user.id);
      await mintSession(page, user);
      await page.goto("/perfil");

      // Reaching for the button destroys nothing: the confirmation, which states
      // the consequence, stands between it and the deletion — and backing out of
      // it leaves the athlete exactly where they were.
      await page.getByTestId("delete-account-start").click();
      await expect(page.getByTestId("delete-account-warning")).toBeVisible();
      await page.getByTestId("delete-account-cancel").click();
      await expect(page.getByTestId("delete-account-warning")).toHaveCount(0);
      await expect(page.getByTestId("profile-card")).toBeVisible();

      await page.getByTestId("delete-account-start").click();
      await page.getByTestId("delete-account-confirm").click();

      // Signed out and returned to the Landing...
      await expect(page).toHaveURL(/localhost:\d+\/$/);
      // ...with the session admitted nowhere in the Shell any more.
      await page.goto("/pines");
      await expect(page).toHaveURL(/\/entrar/);
    } finally {
      await deleteUserIfPresent(user.id);
    }
  });

  test("deletion takes the photo object and every row keyed to the account with it", async ({
    page,
  }) => {
    const user = await createUser();
    const svc = serviceClient();
    try {
      await seedProfile(user.id);
      await mintSession(page, user);
      await page.goto("/perfil");

      // The photo is uploaded through the app, so the object under test is the
      // one the app itself writes, at the path it chooses.
      await page.getByTestId("profile-photo-input").setInputFiles(pngUpload());
      await page.getByTestId("profile-photo-submit").click();
      await expect(page.getByTestId("profile-photo-saved")).toBeVisible();

      // An age rejection also hangs off the account. The pairing is synthetic —
      // a walled account never onboards, so it never has a profile too — but the
      // foreign key it hangs by is the real thing under test.
      const { error: seedRejection } = await svc
        .from("age_rejections")
        .insert({ user_id: user.id, submitted_dob: "2015-01-01" });
      expect(seedRejection).toBeNull();

      const folder = async () =>
        (await svc.storage.from(PHOTO_BUCKET).list(user.id)).data ?? [];

      // Everything is really there before the deletion, so nothing below can
      // pass by having never existed.
      expect(await folder()).not.toEqual([]);
      for (const owned of OWNED_TABLES) {
        expect(await rowsIn(owned, user.id)).toHaveLength(1);
      }

      await page.getByTestId("delete-account-start").click();
      await page.getByTestId("delete-account-confirm").click();
      await expect(page).toHaveURL(/localhost:\d+\/$/);

      // The cascade took every row, and the purge took the object the cascade
      // could never reach.
      for (const owned of OWNED_TABLES) {
        expect(await rowsIn(owned, user.id)).toEqual([]);
      }
      expect(await folder()).toEqual([]);

      // And the session that did it is invalid: the Shell sends it to sign-in.
      await page.goto("/pines");
      await expect(page).toHaveURL(/\/entrar/);
    } finally {
      await deleteUserIfPresent(user.id);
    }
  });

  test("signing in again with the same identity arrives at onboarding step 1, as a new athlete", async ({
    page,
  }) => {
    const first = await createUser();
    let second: MintedUser | undefined;
    try {
      await seedProfile(first.id);
      await mintSession(page, first);
      await page.goto("/perfil");
      await page.getByTestId("delete-account-start").click();
      await page.getByTestId("delete-account-confirm").click();
      await expect(page).toHaveURL(/localhost:\d+\/$/);

      // The same person comes back to the same address — and gets a brand-new
      // account, with nothing of the old one keyed to it.
      second = await createUser(first.email);
      expect(second.id).not.toBe(first.id);
      await page.context().clearCookies();
      await mintSession(page, second);

      // Onboarding step 1, the date-of-birth question: not the app they were
      // Onboarded into, not the profile form, and not the Age wall.
      await page.goto("/pines");
      await expect(page).toHaveURL(/\/registro$/);
      await expect(page.getByTestId("dob-input")).toBeVisible();
      await expect(page.getByTestId("age-wall")).toHaveCount(0);
    } finally {
      await deleteUserIfPresent(first.id);
      if (second) await deleteUserIfPresent(second.id);
    }
  });

  test("one athlete's deletion touches nothing of another's", async ({
    page,
  }) => {
    const leaver = await createUser();
    const stayer = await createUser();
    const svc = serviceClient();
    try {
      await seedProfile(leaver.id);
      await seedProfile(stayer.id);
      // The stayer keeps a photo, so the purge runs with a neighbouring folder
      // in the same bucket it must leave alone.
      const { error: uploadError } = await svc.storage
        .from(PHOTO_BUCKET)
        .upload(profilePhotoPath(stayer.id), PNG, {
          contentType: "image/png",
          upsert: true,
        });
      expect(uploadError).toBeNull();

      await mintSession(page, leaver);
      await page.goto("/perfil");
      await page.getByTestId("delete-account-start").click();
      await page.getByTestId("delete-account-confirm").click();
      await expect(page).toHaveURL(/localhost:\d+\/$/);

      // The stayer's rows and photo survive...
      const { data: stayerRows } = await svc
        .from("profiles")
        .select("id")
        .eq("id", stayer.id);
      expect(stayerRows).toHaveLength(1);
      expect((await svc.storage.from(PHOTO_BUCKET).list(stayer.id)).data ?? [])
        .not.toEqual([]);

      // ...and so does their session: they sign in and find their profile where
      // they left it.
      await page.context().clearCookies();
      await mintSession(page, stayer);
      await page.goto("/perfil");
      await expect(page.getByTestId("profile-card")).toBeVisible();
    } finally {
      await svc.storage
        .from(PHOTO_BUCKET)
        .remove([profilePhotoPath(stayer.id)]);
      await deleteUserIfPresent(leaver.id);
      await deleteUserIfPresent(stayer.id);
    }
  });

  test("an Age-walled account deletes itself from the wall, rejection row and all", async ({
    page,
  }) => {
    const user = await createUser();
    try {
      // Walled the way a real minor is: by submitting an under-18 date of birth
      // to the gate, which records the rejection row this test then watches for.
      await mintSession(page, user);
      await page.goto("/registro");
      await page.getByTestId("dob-input").fill("2015-06-15");
      await page.getByTestId("dob-submit").click();
      await expect(page.getByTestId("age-wall")).toBeVisible();

      const rejections = () => rowsIn(AGE_REJECTIONS, user.id);
      expect(await rejections()).toHaveLength(1);

      // The same one-confirmation ceremony as Perfil, on the one screen this
      // account can reach: reaching for the delete destroys nothing, and backing
      // out of the confirmation — here, closing the disclosure again — leaves the
      // walled athlete exactly where they were.
      await page.getByTestId("delete-account-start").click();
      await expect(page.getByTestId("delete-account-warning")).toBeVisible();
      // Backing out is labelled, not guessed at: the affordance that opened the
      // confirmation reads "Cancelar" while it stands open.
      await expect(
        page.getByTestId("delete-account-start").getByText("Cancelar"),
      ).toBeVisible();
      await page.getByTestId("delete-account-start").click();
      await expect(page.getByTestId("delete-account-warning")).toBeHidden();
      expect(await rejections()).toHaveLength(1);

      await page.getByTestId("delete-account-start").click();
      await page.getByTestId("delete-account-confirm").click();

      // Back on the Landing, with the row that held the minor's submitted DOB
      // gone and the session it was deleted from no longer admitted anywhere.
      await expect(page).toHaveURL(/localhost:\d+\/$/);
      await expect(page.getByTestId("landing-non-affiliation")).toBeVisible();
      expect(await rejections()).toEqual([]);
      await page.goto("/registro");
      await expect(page).toHaveURL(/\/entrar/);
    } finally {
      await deleteUserIfPresent(user.id);
    }
  });

  test("a session-less submission of the confirmed form deletes nothing", async ({
    page,
  }) => {
    const user = await createUser();
    const svc = serviceClient();
    try {
      await seedProfile(user.id);
      await mintSession(page, user);

      // Arm the confirmation, then drop the session before pressing it — the
      // submission arrives with no cookie, which is the shape any forged call
      // has. The action reads the caller from the session and nowhere else, so a
      // caller-less request has nobody to delete.
      await page.goto("/perfil");
      await page.getByTestId("delete-account-start").click();
      await expect(page.getByTestId("delete-account-confirm")).toBeVisible();
      await page.context().clearCookies();
      await page.getByTestId("delete-account-confirm").click();

      await expect(page).toHaveURL(/\/entrar/);
      const { data: rows } = await svc
        .from("profiles")
        .select("id")
        .eq("id", user.id);
      expect(rows).toHaveLength(1);
    } finally {
      await deleteUserIfPresent(user.id);
    }
  });
});
