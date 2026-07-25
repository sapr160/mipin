import "server-only";
import type { PostgrestError } from "@supabase/supabase-js";

/**
 * Whether a PostgREST query failed only because the table doesn't exist yet.
 * PostgREST reports a not-yet-created table as `PGRST205`; some versions surface
 * the raw Postgres `42P01`. Either means the migration that creates the table
 * hasn't been pushed to this project yet.
 *
 * Lets a read treat "table not created" exactly like "no matching row", so
 * profile/age-wall lookups behave correctly on a database that predates their
 * migration — the correct pre-migration answer is always "no row".
 */
export function isMissingTable(error: PostgrestError): boolean {
  return error.code === "PGRST205" || error.code === "42P01";
}

/**
 * The same question for an RPC: whether the call failed only because the function
 * doesn't exist on this project yet. PostgREST reports an unknown function as
 * `PGRST202` (it isn't in the schema cache); the raw Postgres `42883` is the
 * undefined-function code some versions surface instead.
 *
 * Migrations are pushed by hand, separately from the deploy (ADR 0001/0003), so a
 * deploy can briefly run ahead of the database. Callers that treat a missing
 * function as "nothing to do" keep working across that window — appropriate only
 * for a write nobody is waiting on; anything a page's correctness depends on
 * should fail loudly instead.
 */
export function isMissingFunction(error: PostgrestError): boolean {
  return error.code === "PGRST202" || error.code === "42883";
}
