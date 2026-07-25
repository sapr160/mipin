import { type Browser, type Page, test as base, expect } from "@playwright/test";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import type { Gender, ShowMe } from "@/lib/auth/profile-form";
import {
  type PhotoState,
  profilePhotoPath,
} from "@/lib/auth/profile-photo";

/**
 * The Playwright auth fixture (spec #29 / ADR 0003 / issue #31). It replaces
 * only the undrivable third-party leg — Google's consent screen, now the app's
 * one sign-in method (issue #54) — with a real session minted through the
 * `mipin-test` project's service role; everything downstream (the callback's
 * routing, the Shell gate, RLS) runs against the real project.
 *
 * That minting goes through email + password (`signInWithPassword` below), so
 * `mipin-test` must keep Supabase's Email provider enabled even though the app
 * itself no longer offers an email sign-in. Disabling it there — the operator
 * step ADR 0005 scopes to production only — would fail every authed spec.
 *
 * The `authedPage` fixture, per test: creates a confirmed user via the service
 * role, mints a real session, plants the exact `@supabase/ssr` cookies in the
 * page's context, then deletes the user on teardown — cleanup that doubles as
 * a smoke of the service-role deletion path. A test just navigates with the
 * returned page; no user object to reference.
 *
 * Gated behind `RUN_DB_CONNECTIVITY=1` (the same flag `db-connectivity.spec.ts`
 * uses, per the carried-forward CI note on #31): specs that need it must skip
 * when the flag is unset, since the `mipin-test` credentials are not wired in
 * every lane.
 */
export const liveAuthEnabled = process.env.RUN_DB_CONNECTIVITY === "1";

/**
 * Skip a describe when the live-DB credentials aren't wired — call at the top of
 * a describe that uses `authedPage`, so the auth-fixture specs stay skipped (not
 * failed) in lanes without `mipin-test`, mirroring `db-connectivity.spec.ts`.
 */
export function skipWithoutLiveAuth(): void {
  test.skip(
    !liveAuthEnabled,
    "set RUN_DB_CONNECTIVITY=1 (with mipin-test env wired) to run the auth-fixture e2e",
  );
}

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const SECRET_KEY = process.env.SUPABASE_SECRET_KEY;

// The service-role client (like the app's) pulls in realtime, whose constructor
// wants a global WebSocket that Node < 22 lacks. Realtime is never connected
// here, so a stub constructor satisfies the check without side effects.
if (typeof globalThis.WebSocket === "undefined") {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).WebSocket = class {
    constructor() {
      throw new Error("realtime WebSocket is unused in tests");
    }
  };
}

function requireSupabaseEnv(): {
  url: string;
  publishable: string;
  secret: string;
} {
  if (!SUPABASE_URL || !PUBLISHABLE_KEY || !SECRET_KEY) {
    throw new Error(
      "The auth fixture needs mipin-test credentials (NEXT_PUBLIC_SUPABASE_URL, " +
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY). Wire .env.local " +
        "or the CI secrets, and gate the spec behind RUN_DB_CONNECTIVITY=1.",
    );
  }
  return { url: SUPABASE_URL, publishable: PUBLISHABLE_KEY, secret: SECRET_KEY };
}

/**
 * The service-role client (bypasses RLS). The fixture's own primitive for
 * creating/deleting users and seeding rows, and the client specs use to inspect
 * rows a test created — e.g. asserting the values `createProfile` copied onto both
 * profile rows. Same credentials the app's own service client uses.
 */
export function serviceClient() {
  const { url, secret } = requireSupabaseEnv();
  return createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export type MintedUser = { id: string; email: string; password: string };

function randomEmail(): string {
  return `e2e+${crypto.randomUUID()}@mipin.test`;
}

/**
 * Create a confirmed test user via the service role. Pass an `email` to re-create
 * an identity a test has already deleted — the same person signing up again,
 * which is a brand-new account (a new id) reusing the address.
 */
export async function createUser(email = randomEmail()): Promise<MintedUser> {
  const password = crypto.randomUUID();
  const { data, error } = await serviceClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) {
    throw error ?? new Error("createUser returned no user");
  }
  return { id: data.user.id, email, password };
}

/**
 * Delete a test user via the service role — the same `auth.admin.deleteUser`
 * primitive the app's account-deletion action will use.
 */
export async function deleteUser(id: string): Promise<void> {
  const { error } = await serviceClient().auth.admin.deleteUser(id);
  if (error) throw error;
}

/**
 * Delete a test user that the test itself may already have deleted — the cleanup
 * partner of any spec that exercises account deletion. A user the API no longer
 * knows about is the desired end state, not a failure; every other error still
 * throws, so a genuinely stuck fixture user isn't swallowed.
 */
export async function deleteUserIfPresent(id: string): Promise<void> {
  try {
    await deleteUser(id);
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
  }
}

/**
 * A `supabase-js` client authenticated AS `user`, so its JWT is what drives RLS.
 * Use it to assert, at the API level, what one athlete can and cannot read of
 * another's rows — never the service role, which would bypass the very RLS under
 * test.
 */
export async function signedInClient(user: MintedUser) {
  const { url, publishable } = requireSupabaseEnv();
  const client = createClient(url, publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });
  if (error) throw error;
  return client;
}

const heldClients = new Map<string, Awaited<ReturnType<typeof signedInClient>>>();

/**
 * The same client as `signedInClient`, but minted once per athlete and kept.
 *
 * `signedInClient` signs in every time it is called, and a spec that asks the same
 * athlete for the same thing repeatedly — before a rule applies, and after — would
 * otherwise spend dozens of sign-ins on a handful of sessions and push the whole
 * suite into Supabase's auth rate limit, taking unrelated specs down with it. The
 * session is the thing under test in those specs, not the act of minting one; that
 * has its own spec. Reach for `signedInClient` directly when a fresh sign-in IS
 * the point.
 *
 * Keyed by user id, so re-creating an identity (a deleted account signing up
 * again) yields a different id and therefore a different client.
 */
export async function clientFor(user: MintedUser) {
  const held = heldClients.get(user.id);
  if (held) return held;

  const client = await signedInClient(user);
  heldClients.set(user.id, client);
  return client;
}

/**
 * Mint a real session for the user and serialize it into the exact cookies the
 * app's SSR server client reads — by round-tripping through `@supabase/ssr`
 * itself, so the cookie name, encoding and any chunking are never hand-rolled.
 * Cookies are pinned to the localhost test server (non-secure, so they ride
 * over plain http).
 */
async function sessionCookies(email: string, password: string) {
  const { url, publishable } = requireSupabaseEnv();

  const signIn = createClient(url, publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await signIn.auth.signInWithPassword({
    email,
    password,
  });
  if (error || !data.session) {
    throw error ?? new Error("signInWithPassword returned no session");
  }

  const jar: { name: string; value: string; options?: { path?: string } }[] =
    [];
  const ssr = createServerClient(url, publishable, {
    cookies: {
      getAll: () => [],
      setAll: (toSet) => {
        jar.push(...toSet);
      },
    },
  });
  await ssr.auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
  if (jar.length === 0) {
    throw new Error("no auth cookies were serialized from the minted session");
  }

  return jar.map(({ name, value, options }) => ({
    name,
    value,
    domain: "localhost",
    path: options?.path ?? "/",
    httpOnly: false,
    secure: false,
    sameSite: "Lax" as const,
  }));
}

/**
 * Plant a real minted session for `user` into the page's browser context. Call
 * it more than once for the same user to simulate a later sign-in on the same
 * account — the cookies are re-minted, but the account (and anything keyed to it,
 * like an Age wall) is the same. Used by the `authedPage` fixture and directly by
 * specs that manage their own user lifecycle.
 */
export async function mintSession(page: Page, user: MintedUser): Promise<void> {
  await page
    .context()
    .addCookies(await sessionCookies(user.email, user.password));
}

/**
 * Delete an account the way an athlete does — the Perfil ceremony, driven in the
 * user's own fresh browser context.
 *
 * For the specs whose subject is something ELSE that a deletion happens to
 * (a report that must outlive it, a block that must not): they need a second and
 * third athlete to leave, and `page` belongs to whoever the test is really about.
 * Deliberately the real flow rather than `deleteUser` — the flow is what ADR 0004
 * makes its promise about, and a SQL delete would prove the cascade while proving
 * nothing about the ceremony that triggers it.
 *
 * Not for `account-deletion.spec.ts`, where the ceremony is the subject and its
 * steps — reaching for the button, backing out of the confirmation — are each
 * asserted on the way through.
 */
export async function deleteAccountFromPerfil(
  browser: Browser,
  user: MintedUser,
): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await mintSession(page, user);
  await page.goto("/perfil");
  await page.getByTestId("delete-account-start").click();
  await page.getByTestId("delete-account-confirm").click();
  await expect(page).toHaveURL(/localhost:\d+\/$/);
  await context.close();
}

/**
 * Make `userId` an Onboarded athlete by seeding both profile rows via the service
 * role — setup for specs that need to be past the Shell gate but aren't testing
 * onboarding itself (the Shell admits only Onboarded users since issue #34).
 * Bypasses RLS and the creation RPC deliberately; the CHECK constraints still
 * apply, so the codes are real vocabulary values.
 */
export async function seedProfile(userId: string): Promise<void> {
  const svc = serviceClient();
  const now = new Date().toISOString();

  const { error: publicError } = await svc.from("profiles").insert({
    id: userId,
    display_name: "Test Athlete",
    delegation: "DO",
    sport: "athletics",
    gender: "woman",
    bio: null,
    locale: "es",
  });
  if (publicError) throw publicError;

  const { error: privateError } = await svc.from("profiles_private").insert({
    id: userId,
    dob: "1994-03-12",
    show_me: "everyone",
    consent_age_accuracy_at: now,
    consent_terms_privacy_at: now,
    first_touch_source: null,
  });
  if (privateError) throw privateError;
}

/**
 * The traits a spec can vary on a seeded athlete, beyond the name. Everything here
 * is arrangement the app itself has no fixture for: `seedProfile`'s constants are
 * fine for a spec about walls or queues, but a spec about the Deck (issue #70) is
 * ABOUT who is eligible for whom, so gender, "show me" and the photo's moderation
 * state are the whole subject and have to be settable.
 *
 * Omitted traits keep `seedProfile`'s values — a woman who shows everyone, with no
 * photo at all.
 */
export type AthleteTraits = {
  gender?: Gender;
  showMe?: ShowMe;
  delegation?: string;
  /**
   * The photo's moderation state, with the canonical object path to match. The
   * bytes are NOT uploaded: a spec that only needs an athlete to be dealable wants
   * the row the Deck reads, not a Storage object. Pass a state to specs that render
   * the photo, and upload separately.
   */
  photo?: PhotoState;
};

/**
 * An Onboarded athlete with a name of their own — `seedProfile` plus a display
 * name, so that a spec about snapshots, queues or walls can tell its people apart
 * on screen (every seeded profile is otherwise "Test Athlete") — and, optionally,
 * the traits that decide who they are eligible for.
 *
 * The photo columns are written by the service role, which the trigger guarding
 * them lets through (it refuses the two client roles only); `photo_updated_at` is
 * still stamped by the database, so a seeded 'pending' photo joins the Admin's
 * queue exactly like an uploaded one.
 */
export async function seedAthlete(
  displayName: string,
  traits: AthleteTraits = {},
): Promise<MintedUser> {
  const user = await createUser();
  await seedProfile(user.id);

  const svc = serviceClient();
  const { error } = await svc
    .from("profiles")
    .update({
      display_name: displayName,
      ...(traits.gender ? { gender: traits.gender } : {}),
      ...(traits.delegation ? { delegation: traits.delegation } : {}),
      ...(traits.photo
        ? { photo_path: profilePhotoPath(user.id), photo_state: traits.photo }
        : {}),
    })
    .eq("id", user.id);
  if (error) throw error;

  if (traits.showMe) {
    const { error: privateError } = await svc
      .from("profiles_private")
      .update({ show_me: traits.showMe })
      .eq("id", user.id);
    if (privateError) throw privateError;
  }

  return user;
}

/**
 * Grant admin privilege by inserting the user's `admins` row via the service role
 * (issue #58 / ADR 0006) — the exact stand-in for the operator's hand-insert in
 * the Supabase dashboard, which is the only way privilege is ever granted and is
 * inherently undrivable from a browser. Deliberately the service role: no client
 * JWT can write this table at all, which is the point of the design.
 */
export async function grantAdmin(userId: string): Promise<void> {
  const { error } = await serviceClient()
    .from("admins")
    .insert({ user_id: userId });
  if (error) throw error;
}

/**
 * Revoke admin privilege by deleting the row — the dashboard's other half. A
 * spec uses it to assert the gate closes again, so privilege can be seen to be
 * the row and nothing else (no cached claim in the session).
 */
export async function revokeAdmin(userId: string): Promise<void> {
  const { error } = await serviceClient()
    .from("admins")
    .delete()
    .eq("user_id", userId);
  if (error) throw error;
}

/**
 * The operator the Panel is for: an Onboarded account with an `admins` row and a
 * session in `page`. Onboarded because a bounced Admin would land in the Shell, and
 * a spec that fails the gate should fail on the Panel's assertions rather than on
 * an onboarding redirect.
 */
export async function signInAsAdmin(
  page: Page,
  user: MintedUser,
): Promise<void> {
  await seedProfile(user.id);
  await grantAdmin(user.id);
  await mintSession(page, user);
}

export const test = base.extend<{ authedPage: Page; onboardedPage: Page }>({
  authedPage: async ({ page }, use) => {
    const user = await createUser();
    await mintSession(page, user);
    // `use` is Playwright's fixture runner, not a React hook.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    await use(page);
    await deleteUser(user.id);
  },
  onboardedPage: async ({ page }, use) => {
    const user = await createUser();
    await seedProfile(user.id);
    await mintSession(page, user);
    // eslint-disable-next-line react-hooks/rules-of-hooks
    await use(page);
    await deleteUser(user.id);
  },
});

export { expect };
