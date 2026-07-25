import type { Page } from "@playwright/test";
import {
  createUser,
  deleteUser,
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
import { PNG, pngUpload } from "./support/image";
import { QUEUE_PAGE_SIZE } from "@/lib/admin/panel";
import {
  PHOTO_BUCKET,
  photoDisposition,
  type PhotoState,
  profilePhotoPath,
} from "@/lib/auth/profile-photo";

/**
 * The profile-photo queue in the Panel (issue #59, spec #57): the moderation loop
 * that replaces hand-editing rows in the Supabase dashboard. Driven as real pages
 * against the real `mipin-test` project — an athlete uploads through Perfil, the
 * Admin approves or rejects in `/admin`, and the consequences are asserted where
 * the people involved would see them.
 *
 * The one place that isn't a page is the SECOND athlete's view: no screen renders
 * another athlete yet (feeds and swipe are later clusters). So a peer's half is
 * asserted the way `profile-photo-live.spec.ts` established — the peer's own
 * signed-in client reads the row RLS lets them read, and that state is run through
 * `photoDisposition`, the app's one visibility rule, to get the render decision
 * their page will make. Swap in the real page when cluster 4/6 ships one.
 *
 * The queue is a GLOBAL list, so specs running in parallel (any that leave a photo
 * pending) put their own rows in it. Every assertion here is therefore scoped to a
 * row this test created, or is a self-consistency check of one rendered page — the
 * one exception is the empty-state test, which waits for a quiet moment.
 *
 * Gated behind RUN_DB_CONNECTIVITY=1 like the other live-DB specs, and requires
 * the photo_updated_at migration pushed to mipin-test (`npm run db:push`).
 */

/** The user ids of the queue's items, in rendered order. */
async function queuedUserIds(page: Page): Promise<(string | null)[]> {
  return page
    .locator('[data-testid="admin-photo-item"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-user")));
}

/** One queue item, by whose photo it is. */
function queueItem(page: Page, userId: string) {
  return page.locator(
    `[data-testid="admin-photo-item"][data-user="${userId}"]`,
  );
}

/**
 * Give a seeded athlete their own name and delegation, so what the queue renders
 * is demonstrably the uploader's and not the fixture's constant.
 */
async function nameAthlete(
  userId: string,
  displayName: string,
  delegation: string,
): Promise<void> {
  const { error } = await serviceClient()
    .from("profiles")
    .update({ display_name: displayName, delegation })
    .eq("id", userId);
  if (error) throw error;
}

/** An Admin with a session in `page` — the operator this whole panel is for. */
async function signInAsAdmin(page: Page, user: MintedUser): Promise<void> {
  await seedProfile(user.id);
  await grantAdmin(user.id);
  await mintSession(page, user);
}

/**
 * An athlete uploading a photo the way athletes do: their own browser, the Perfil
 * tab's real form. Returns once their own card shows it awaiting approval, which
 * is the moment it joins the queue.
 */
async function uploadThroughPerfil(
  page: Page,
  file = pngUpload(),
): Promise<void> {
  await page.goto("/perfil");
  await page.getByTestId("profile-photo-input").setInputFiles(file);
  await page.getByTestId("profile-photo-submit").click();
  await expect(page.getByTestId("profile-photo-pending")).toBeVisible();
}

/**
 * A photo waiting in the queue, seeded without a browser: the service role writes
 * the object (the app's own upload path) and the owner's client calls the RPC that
 * is the only in-app "→ pending" transition. For the specs whose subject is the
 * queue itself rather than the upload.
 */
async function seedPendingPhoto(user: MintedUser): Promise<void> {
  const { error: uploadError } = await serviceClient()
    .storage.from(PHOTO_BUCKET)
    .upload(profilePhotoPath(user.id), PNG, {
      contentType: "image/png",
      upsert: true,
    });
  if (uploadError) throw uploadError;

  const client = await signedInClient(user);
  const { error } = await client.rpc("set_profile_photo");
  if (error) throw error;
}

/** The photo's stored moderation state and path, read past RLS. */
async function photoRow(userId: string) {
  const { data } = await serviceClient()
    .from("profiles")
    .select("photo_state, photo_path")
    .eq("id", userId)
    .single();
  return data as { photo_state: PhotoState | null; photo_path: string | null };
}

test.describe("the profile-photo queue", () => {
  skipWithoutLiveAuth();
  test.use({ locale: "es-DO" });

  test("upload → queue → approve: the photo goes live for other athletes", async ({
    page,
    browser,
  }) => {
    const owner = await createUser();
    const operator = await createUser();
    const peer = await createUser();
    const svc = serviceClient();
    try {
      await seedProfile(owner.id);
      await nameAthlete(owner.id, "Ana Fotógrafa", "PA");
      await seedProfile(peer.id);

      // The athlete uploads in their own browser, through the real form.
      const ownerContext = await browser.newContext();
      const ownerPage = await ownerContext.newPage();
      await mintSession(ownerPage, owner);
      await uploadThroughPerfil(ownerPage);

      // A second athlete sees the placeholder while it is unreviewed: the state
      // their client can read, put through the app's visibility rule.
      const peerClient = await signedInClient(peer);
      const asPeerSees = async () => {
        const { data } = await peerClient
          .from("profiles")
          .select("photo_state")
          .eq("id", owner.id)
          .single();
        return (data?.photo_state ?? null) as PhotoState | null;
      };
      expect(photoDisposition(await asPeerSees(), false)).toEqual({
        render: "placeholder",
        rejected: false,
      });

      // The Admin finds it waiting, full-size, with who it belongs to.
      await signInAsAdmin(page, operator);
      await page.goto("/admin");
      const item = queueItem(page, owner.id);
      await expect(item).toBeVisible();
      await expect(item).toContainText("Ana Fotógrafa");
      await expect(item).toContainText("Panamá");

      // The image really renders: the service-role signed URL served bytes to the
      // operator's browser, not a broken image.
      const image = item.getByTestId("admin-photo-image");
      await expect
        .poll(async () =>
          image.evaluate(
            (el) =>
              (el as HTMLImageElement).complete &&
              (el as HTMLImageElement).naturalWidth > 0,
          ),
        )
        .toBe(true);

      // The tab's count is the live number of photos waiting — the queue this
      // very page is showing. Asserted against the rendered list rather than a
      // fixed number, because other specs' rows share the queue; the two are the
      // same number only while it fits on one page, which the assertion inside
      // states rather than assumes.
      //
      // Re-rendered until they agree, because they are NOT one read: the count is
      // the Panel layout's and the list is the page's, and React renders those in
      // parallel, so a photo that another spec uploads or clears in between leaves
      // the pair momentarily off by one. The property is "at rest, the count is
      // the queue's length" — polling is what asks it at rest.
      const countMatchesQueue = async () => {
        await expect
          .poll(
            async () => {
              await page.reload();
              const rendered = (await queuedUserIds(page)).length;
              expect(rendered).toBeLessThan(QUEUE_PAGE_SIZE);
              const shown = await page
                .getByTestId("admin-tab-count-fotos")
                .innerText();
              return Number(shown) - rendered;
            },
            {
              message:
                "the tab's count never settled on the queue it was showing",
            },
          )
          .toBe(0);
      };
      await countMatchesQueue();

      // Approve: the item leaves the queue, and the count still tallies.
      await item.getByTestId("admin-photo-approve").click();
      await expect(item).toHaveCount(0);
      await countMatchesQueue();

      // Approve flipped the state and nothing else.
      const row = await photoRow(owner.id);
      expect(row.photo_state).toBe("approved");
      expect(row.photo_path).toBe(profilePhotoPath(owner.id));

      // The second athlete's page now renders the real photo...
      expect(photoDisposition(await asPeerSees(), false)).toEqual({
        render: "photo",
        pending: false,
      });

      // ...and the only read path that exists serves its bytes.
      const { data: signed, error: signError } = await svc.storage
        .from(PHOTO_BUCKET)
        .createSignedUrl(profilePhotoPath(owner.id), 60);
      expect(signError).toBeNull();
      const served = await fetch(signed!.signedUrl);
      expect(served.ok).toBe(true);

      // For the owner, approval is silent plumbing: the badge is simply gone.
      await ownerPage.reload();
      await expect(ownerPage.getByTestId("profile-photo")).toBeVisible();
      await expect(ownerPage.getByTestId("profile-photo-pending")).toHaveCount(
        0,
      );
      await ownerContext.close();
    } finally {
      await svc.storage.from(PHOTO_BUCKET).remove([profilePhotoPath(owner.id)]);
      await deleteUser(owner.id);
      await deleteUser(operator.id);
      await deleteUser(peer.id);
    }
  });

  test("reject: the file is deleted, the owner is told generically, and a new photo comes back to the queue", async ({
    page,
    browser,
  }) => {
    const owner = await createUser();
    const operator = await createUser();
    const svc = serviceClient();
    try {
      await seedProfile(owner.id);

      const ownerContext = await browser.newContext();
      const ownerPage = await ownerContext.newPage();
      await mintSession(ownerPage, owner);
      await uploadThroughPerfil(ownerPage);

      await signInAsAdmin(page, operator);
      await page.goto("/admin");
      const item = queueItem(page, owner.id);
      await expect(item).toBeVisible();
      await item.getByTestId("admin-photo-reject").click();
      await expect(item).toHaveCount(0);

      // The file is gone from Storage — the point of rejecting rather than
      // hiding — while the path column stays as it was (it is deterministic, and
      // nothing renders a non-approved photo to anyone).
      const folder = (await svc.storage.from(PHOTO_BUCKET).list(owner.id)).data;
      expect(folder).toEqual([]);
      const row = await photoRow(owner.id);
      expect(row.photo_state).toBe("rejected");
      expect(row.photo_path).toBe(profilePhotoPath(owner.id));

      // The owner learns only that it didn't pass, and can try again on the spot.
      await ownerPage.reload();
      await expect(
        ownerPage.getByTestId("profile-photo-rejected"),
      ).toBeVisible();
      await expect(
        ownerPage.getByTestId("profile-photo-placeholder"),
      ).toBeVisible();
      await expect(ownerPage.getByTestId("profile-photo")).toHaveCount(0);

      // Re-uploading goes back to pending through the same RPC, and the Admin
      // sees the new photo waiting.
      await uploadThroughPerfil(ownerPage, pngUpload("segunda.png"));
      expect((await photoRow(owner.id)).photo_state).toBe("pending");

      await page.goto("/admin");
      await expect(queueItem(page, owner.id)).toBeVisible();
      await ownerContext.close();
    } finally {
      await svc.storage.from(PHOTO_BUCKET).remove([profilePhotoPath(owner.id)]);
      await deleteUser(owner.id);
      await deleteUser(operator.id);
    }
  });

  test("the queue is oldest-first, so nobody waits longer for being early", async ({
    page,
  }) => {
    const first = await createUser();
    const second = await createUser();
    const operator = await createUser();
    const svc = serviceClient();
    try {
      await seedProfile(first.id);
      await seedProfile(second.id);
      // In this order, deliberately: `first` has been waiting longer.
      await seedPendingPhoto(first);
      await seedPendingPhoto(second);

      await signInAsAdmin(page, operator);
      await page.goto("/admin");
      await expect(queueItem(page, first.id)).toBeVisible();
      await expect(queueItem(page, second.id)).toBeVisible();

      // Relative order is what matters — other specs' photos may sit anywhere in
      // the same list.
      const ids = await queuedUserIds(page);
      expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id));
    } finally {
      await svc.storage
        .from(PHOTO_BUCKET)
        .remove([profilePhotoPath(first.id), profilePhotoPath(second.id)]);
      await deleteUser(first.id);
      await deleteUser(second.id);
      await deleteUser(operator.id);
    }
  });

  test("a photo swapped while the Admin was looking at it is not the one the click acts on", async ({
    page,
  }) => {
    // The queue hands out a decision about an IMAGE, and the owner can replace it
    // between the render and the click without the row changing shape — same
    // athlete, same path, still pending. Neither act may land on the new photo:
    // approving would publish something nobody reviewed, rejecting would delete it.
    const owner = await createUser();
    const operator = await createUser();
    const svc = serviceClient();
    try {
      await seedProfile(owner.id);
      await seedPendingPhoto(owner);
      await signInAsAdmin(page, operator);
      await page.goto("/admin");
      const item = queueItem(page, owner.id);
      await expect(item).toBeVisible();

      // The owner uploads a different photo over the one on the Admin's screen.
      await seedPendingPhoto(owner);

      // Approve applies nothing, says so, and leaves the new photo waiting.
      await item.getByTestId("admin-photo-approve").click();
      await expect(page.getByTestId("admin-photo-notice")).toBeVisible();
      expect((await photoRow(owner.id)).photo_state).toBe("pending");
      await expect(queueItem(page, owner.id)).toBeVisible();

      // Same for Reject, whose mistake would be unrecoverable: the file survives.
      await seedPendingPhoto(owner);
      await item.getByTestId("admin-photo-reject").click();
      await expect(page.getByTestId("admin-photo-notice")).toBeVisible();
      expect((await photoRow(owner.id)).photo_state).toBe("pending");
      const folder = (await svc.storage.from(PHOTO_BUCKET).list(owner.id)).data;
      expect(folder?.map((object) => object.name)).toEqual(["photo"]);
    } finally {
      await svc.storage.from(PHOTO_BUCKET).remove([profilePhotoPath(owner.id)]);
      await deleteUser(owner.id);
      await deleteUser(operator.id);
    }
  });

  test("neither action works once the admins row is gone, even from an open queue", async ({
    page,
  }) => {
    // The gate on the ACTIONS, not just on the pages (ADR 0006): a Server Action
    // runs no layout, so each one re-checks privilege itself. Revoking the row
    // while the queue is open is the only way to drive a real, correctly-formed
    // moderation POST from a browser that is no longer an Admin's.
    const owner = await createUser();
    const operator = await createUser();
    const svc = serviceClient();
    try {
      await seedProfile(owner.id);
      await seedPendingPhoto(owner);
      await signInAsAdmin(page, operator);

      for (const action of ["admin-photo-approve", "admin-photo-reject"]) {
        await page.goto("/admin");
        const item = queueItem(page, owner.id);
        await expect(item).toBeVisible();

        await revokeAdmin(operator.id);
        await item.getByTestId(action).click();

        // Bounced into the app, and the photo is untouched: still pending, file
        // still there.
        await expect(page).toHaveURL(/\/pines/);
        expect((await photoRow(owner.id)).photo_state).toBe("pending");
        const folder = (await svc.storage.from(PHOTO_BUCKET).list(owner.id))
          .data;
        expect(folder?.map((object) => object.name)).toEqual(["photo"]);

        await grantAdmin(operator.id);
      }
    } finally {
      await svc.storage.from(PHOTO_BUCKET).remove([profilePhotoPath(owner.id)]);
      await deleteUser(owner.id);
      await deleteUser(operator.id);
    }
  });

  test("an empty queue says so", async ({ page }) => {
    // The poll below may wait out other specs' photos, which takes longer than
    // the default per-test budget allows — without this the test dies at 30s
    // with a generic timeout instead of ever reaching its own message.
    test.setTimeout(120_000);

    const operator = await createUser();
    try {
      await signInAsAdmin(page, operator);

      // "Empty" is a global condition, and the photo specs alongside this one
      // hold rows pending for a few seconds at a time — so it is a moment to wait
      // for, not a given. The assertion itself is the real page.
      await expect
        .poll(
          async () => {
            await page.goto("/admin");
            return page.getByTestId("admin-photo-queue-empty").isVisible();
          },
          {
            timeout: 60_000,
            message: "the pending queue never drained",
          },
        )
        .toBe(true);
      await expect(page.getByTestId("admin-tab-count-fotos")).toHaveText("0");
    } finally {
      await deleteUser(operator.id);
    }
  });
});
