import { expect, test } from "@playwright/test";

/**
 * The sign-in page (issue #31): the dedicated `/entrar` destination of the
 * Landing CTA. Asserted at the browser seam, logged-out — no session needed, so
 * this runs in the standing suite.
 *
 * Since issue #54 Google is the only way in: the absence of any email field is
 * asserted as hard as the Google button's presence, so a magic-link path can't
 * creep back unnoticed. That also removes the suite's only spec that touched a
 * mail-sending code path — nothing here depends on email any more.
 */
test.describe("the sign-in page", () => {
  test("renders the non-affiliation line and Google as the only way in (Spanish)", async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale: "es-DO" });
    const page = await context.newPage();
    await page.goto("/entrar");

    await expect(
      page.getByRole("heading", { name: /Entra a mipin/ }),
    ).toBeVisible();

    const nonAffiliation = page.getByTestId("signin-non-affiliation");
    await expect(nonAffiliation).toContainText(/sin afiliaci|no tiene afiliaci/i);
    await expect(nonAffiliation).toContainText(/Santo Domingo 2026/);

    const google = page.getByTestId("google-signin");
    await expect(google).toBeVisible();
    await expect(google).toContainText(/Google/);

    // No email field and no form anywhere in the sign-in surface (the Header
    // and Footer sit outside `main`). Asserted as the absence of the email
    // path, not as a count of controls: a second OAuth provider is a decision
    // ADR 0005 leaves open, and adding one must not fail this spec.
    await expect(page.locator("main input")).toHaveCount(0);
    await expect(page.locator("main form")).toHaveCount(0);

    await context.close();
  });

  test("renders bilingually — English copy under an English browser", async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale: "en-US" });
    const page = await context.newPage();
    await page.goto("/entrar");

    await expect(
      page.getByRole("heading", { name: /Sign in to mipin/ }),
    ).toBeVisible();
    await expect(page.getByTestId("google-signin")).toContainText(/Google/);
    await expect(page.locator("main input")).toHaveCount(0);
    await expect(page.locator("main form")).toHaveCount(0);

    await context.close();
  });

  test("surfaces a generic error when the callback bounces back with ?error=", async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale: "es-DO" });
    const page = await context.newPage();
    await page.goto("/entrar?error=exchange_failed");

    const notice = page.getByTestId("signin-error");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(/No pudimos completar/);
    // The button still renders so the visitor can retry.
    await expect(page.getByTestId("google-signin")).toBeVisible();

    await context.close();
  });
});
