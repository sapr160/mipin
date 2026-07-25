import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { isMissingTable } from "@/lib/supabase/errors";

/**
 * Bans (issue #61, spec #57, domain term "Ban") — the whole table, in one module,
 * because it has exactly one writer and two readers and they all live server-side:
 * the Panel applies and lifts bans (ADR 0006), and the Shell's gate asks whether
 * the athlete in front of it is banned.
 *
 * Everything here runs as the SERVICE ROLE, which for this table is not the
 * Panel's convention but its only possibility: `bans` has no RLS policy at all and
 * revokes every verb from `anon` and `authenticated`, so no JWT can read or write
 * a ban — the banned athlete's own least of all, which is what keeps the Admin's
 * note admin-only.
 *
 * The service role bypasses RLS, so nothing in this file is protected by the
 * database. `requireAdmin` in the calling action is the whole gate for the Panel's
 * half (ADR 0006); the gate's half asks only about the user it was handed, which
 * every caller takes from a verified session. That is why this module takes no
 * session and resolves no user.
 *
 * A ban is never deleted and never rewritten: `liftBan` stamps `lifted_at` and
 * that is the entirety of "unban". Re-banning writes a second row. Both rules are
 * the database's (see the migration), not this module's.
 *
 * Deliberately `lib/moderation/` rather than `lib/admin/`: a ban is not a Panel
 * view. Half of what it does happens on the athlete's side of the app, on every
 * request they make.
 */

/**
 * Whether this account is banned right now — an unlifted `bans` row exists for it.
 * The Shell gate's question, asked once per request at the same choke point as
 * Onboarded and the Age wall.
 *
 * EVERY MUTATING ATHLETE-FACING SERVER ACTION MUST ASK IT TOO. The wall keeps the
 * session alive on purpose (a banned athlete can still appeal and still delete
 * their account), and a Server Action runs no layout — so a tab rendered before
 * the ban still holds live action ids, and without this check a banned athlete
 * could go on renaming themselves, pushing photos into the Fotos queue and filing
 * Reports from it. This is the athlete-side twin of the rule ADR 0006 states for
 * the Panel, and it is the same rule for the same reason: a gate that only covers
 * GETs covers half the app.
 *
 * The refusal is each action's own to shape, which is why this is a question and
 * not a redirect: a form action lands the athlete back on a Shell route, where the
 * layout renders the wall, while an action with no page to return to just declines.
 *
 * Not asked by the two acts the wall itself offers (`signOut`, `deleteAccount`) —
 * refusing those would trap a banned athlete in an account they cannot leave — nor
 * by the ones that write nothing but the caller's own bookkeeping (`markTabSeen`,
 * `setLocale`): those grant no access to anything and are on the hot path for every
 * athlete, banned or not.
 *
 * A not-yet-created table reads as "not banned", like `hasProfile` and
 * `isAgeRejected` and unlike the Panel's queues: migrations are pushed by hand,
 * separately from the deploy (ADR 0001/0003), and on a database that predates this
 * one the correct answer really is "nobody is banned yet" — no ban can exist in a
 * table that doesn't. Failing loudly instead would take the whole app down for
 * every athlete over a migration the operator hasn't pushed yet, which is a far
 * worse trade here than on a screen only the Admin sees. Any other error is a real
 * fault and propagates.
 */
export async function isBanned(userId: string): Promise<boolean> {
  const { data, error } = await createServiceClient()
    .from("bans")
    .select("id")
    .eq("user_id", userId)
    .is("lifted_at", null)
    .maybeSingle();

  if (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }

  return data !== null;
}

/**
 * A ban still in force, as the Panel's active-bans section shows it. `userId` is
 * null once that account has been deleted (ADR 0004's carve-out): the ban stands
 * as evidence, under the name it was applied with, but there is nobody left to
 * restore — which is why the id is carried explicitly rather than assumed.
 */
export type ActiveBan = {
  id: string;
  userId: string | null;
  /** The name snapshot the ban was applied under, not a join. */
  userName: string;
  note: string | null;
  /** When it was applied, as stored — the view decides how to say it. */
  createdAt: string;
};

/**
 * Every ban currently in force, newest-first: the Admin's list of who is out.
 * Uncapped, unlike the two queues — the active-ban count in a Games-sized app is
 * a handful, and a page that silently hid the person an appeal is about would be
 * worse than a long list.
 */
export async function listActiveBans(): Promise<ActiveBan[]> {
  const { data, error } = await createServiceClient()
    .from("bans")
    .select("id, user_id, user_name, note, created_at")
    .is("lifted_at", null)
    .order("created_at", { ascending: false });
  if (error) throw error;

  return (data ?? []).map((row) => ({
    id: row.id,
    userId: row.user_id,
    userName: row.user_name,
    note: row.note,
    createdAt: row.created_at,
  }));
}

/**
 * What applying a ban did:
 *   - `banned`   — the athlete is out; a new row records it;
 *   - `already`  — they were already banned, so nothing was written. The partial
 *                  unique index is what says so, in the same statement that tried
 *                  to write: "banned" is one fact about an account, and asking for
 *                  it twice must not produce two.
 */
export type BanOutcome = "banned" | "already";

/**
 * Ban an athlete. Only the two facts the row is ABOUT are sent — who, and the
 * Admin's note; the name snapshot and the dates are stamped by the database (see
 * the migration), so no caller of this function can put a name of its own choosing
 * on a piece of moderation evidence.
 *
 * A duplicate (23505) is an outcome, not an error: two moderators, or one operator
 * with two tabs, acting on two reports about the same person is an ordinary thing
 * to do and the second one must not 500. Anything else propagates.
 */
export async function banUser(
  userId: string,
  note: string | null,
): Promise<BanOutcome> {
  const { error } = await createServiceClient()
    .from("bans")
    .insert({ user_id: userId, note });

  if (error) {
    if (error.code === UNIQUE_VIOLATION) return "already";
    throw error;
  }

  return "banned";
}

/** Postgres' unique-violation code — here, the one-active-ban-per-user index. */
const UNIQUE_VIOLATION = "23505";

/**
 * What lifting a ban did:
 *   - `applied` — the athlete is restored, and the row is stamped with when;
 *   - `stale`   — nothing was applied: that ban was no longer in force (lifted in
 *                 another tab, or by another moderator).
 */
export type LiftOutcome = "applied" | "stale";

/**
 * Unban: the row is stamped, never deleted (spec #57 user story 25), and the
 * athlete's next request passes the gate normally — there is nothing else to
 * restore, because a ban never took anything away.
 *
 * `is("lifted_at", null)` is the whole guard, and it is what makes the act
 * idempotent in the only way that matters: a ban lifted since the page rendered
 * matches nothing, so the caller learns the decision is stale instead of stamping
 * a fresh date over the one that recorded when the athlete actually got back in.
 * One statement, so there is no window between checking and writing.
 *
 * The timestamp sent is the app server's clock, which the database then replaces
 * with its own (the `stamp_ban_lift` trigger) — PostgREST has no way to send
 * `now()`, and a lift dated by a client that runs a second slow would sit before
 * the ban it lifts.
 */
export async function liftBan(id: string): Promise<LiftOutcome> {
  const { data, error } = await createServiceClient()
    .from("bans")
    .update({ lifted_at: new Date().toISOString() })
    .eq("id", id)
    .is("lifted_at", null)
    .select("id")
    .maybeSingle();
  if (error) throw error;

  return data ? "applied" : "stale";
}
