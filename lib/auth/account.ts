import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/service";
import { PHOTO_BUCKET } from "@/lib/auth/profile-photo";

/**
 * Self-serve account deletion (issue #37) — the privacy policy's "borra tu
 * cuenta y tus datos cuando quieras" made mechanical, subject to the one
 * exception that policy states and ADR 0004 encodes: moderation evidence
 * (reports, bans) references users with SET NULL and deliberately survives.
 * Nothing here needs to implement that carve-out; it must simply not defeat it,
 * which is why this deletes the account and lets the foreign keys decide what
 * follows. Two steps, in this order, and nothing else:
 *
 *   1. purge the athlete's Storage folder — objects have no user foreign key, so
 *      nothing removes them for us (the warning left in the profile-photos
 *      migration);
 *   2. delete the auth user with the service role — every user-referencing table
 *      cascades from `auth.users` (profiles, profiles_private, age_rejections and
 *      every future CASCADE table), so the rows go with it.
 *
 * There is deliberately no per-table clean-up list here: ADR 0004 makes deletion
 * completeness structural, so a new table is covered by choosing its FK, not by
 * remembering to edit this file. The Storage purge is the one thing the cascade
 * cannot reach, which is exactly why it is spelled out.
 *
 * The caller passes the id it read from its OWN session; this module never
 * resolves a user itself, so "delete someone else" is not expressible from a
 * form. Service-role only — `server-only` keeps the secret key out of any client
 * bundle (ADR 0003).
 */
export async function purgeAccount(userId: string): Promise<void> {
  const service = createServiceClient();

  // Storage FIRST, deliberately, because only one of the two failure modes is
  // recoverable. Purge fails → nothing is deleted, the athlete retries. Purge
  // succeeds but the user delete fails → the photo is gone while the account
  // lives on (its profile row still claims a photo, which renders as the neutral
  // placeholder — `resolveProfilePhoto` fails safe when an object won't sign),
  // and a retry finishes the job, because an empty folder purges as a no-op. The
  // reverse order trades that recoverable loss for a permanent one: an object
  // with no account left to retry from, which no later job would ever collect.
  await purgeProfileStorage(service, userId);

  const { error } = await service.auth.admin.deleteUser(userId);
  if (error) throw error;
}

/**
 * Remove every object under the athlete's own `<uid>/` folder in the private
 * photo bucket. Written against the folder rather than the single known
 * `<uid>/photo` key so that whatever the app has put there — today's one photo,
 * anything a later feature adds — goes with the account; the folder is flat by
 * construction (`profilePhotoPath` is the only writer), so one listing sees all
 * of it. An empty folder lists as nothing and is a no-op, which is the normal
 * case for an athlete who never uploaded.
 */
async function purgeProfileStorage(
  service: SupabaseClient,
  userId: string,
): Promise<void> {
  const bucket = service.storage.from(PHOTO_BUCKET);

  const { data: objects, error: listError } = await bucket.list(userId);
  if (listError) throw listError;
  if (!objects || objects.length === 0) return;

  const { error: removeError } = await bucket.remove(
    objects.map((object) => `${userId}/${object.name}`),
  );
  if (removeError) throw removeError;
}
