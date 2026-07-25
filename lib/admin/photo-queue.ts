import "server-only";
import { QUEUE_PAGE_SIZE } from "@/lib/admin/panel";
import { createServiceClient } from "@/lib/supabase/service";
import { PHOTO_BUCKET, type PhotoState } from "@/lib/auth/profile-photo";

/**
 * The profile-photo queue's data layer (issue #59, spec #57): what is waiting to
 * be reviewed, and the two moderation acts. Everything here runs as the SERVICE
 * ROLE, which ADR 0006 makes the Panel's only data path — two existing facts force
 * it, and both apply to every function below: the `reject_client_photo_writes`
 * trigger refuses any `authenticated` write to the photo columns (an Admin's own
 * JWT included), and the private bucket has no client read policy at all, so only
 * the service role can sign a queued photo for display.
 *
 * The service role bypasses RLS, so nothing in this file is protected by the
 * database — `requireAdmin` in the calling action is the whole gate (ADR 0006).
 * That is the reason this module takes no session and resolves no user: it can
 * only be reached from server code that has already established who is asking.
 *
 * Approve/Reject act on a `ReviewedPhoto`, not on an athlete: the Admin decides
 * about an image they LOOKED AT, and the owner can replace it between the render
 * and the click, leaving the same row, the same path and the same 'pending' state
 * holding a different picture. See `claimPendingPhoto` for how that is held to.
 */

/**
 * Which photo an act is about: whose it is, and which version of it the Admin had
 * in front of them (`profiles.photo_updated_at`, stamped by the database on every
 * upload — the current rule is migration 20260725132334's). The two travel
 * together everywhere, and as one value they cannot be passed in the wrong order.
 */
export type ReviewedPhoto = {
  userId: string;
  stamp: string;
};

/**
 * One photo waiting for review: which photo it is, who uploaded it, and a
 * short-lived signed URL to see it full-size. `url` is null when the object can't
 * be signed (an upload that never finished, or one already removed) — the item
 * still belongs in the queue, because its row is still pending and only a
 * moderation act can clear it.
 */
export type PendingPhoto = ReviewedPhoto & {
  displayName: string;
  /** The stored delegation code; the view resolves it to a name. */
  delegation: string;
  url: string | null;
};

/**
 * How long a queued photo's URL stays valid. Longer than the render-and-fetch
 * window `resolveProfilePhoto` needs, because the Admin reviews with the page
 * open — but still a bearer token for a private object, so minutes, not hours.
 */
const QUEUE_URL_TTL_SECONDS = 300;

/**
 * How many photos are waiting — the Fotos tab's count. Deliberately the exact
 * total rather than the length of the page above it.
 *
 * A missing column or table is a real fault here and propagates, unlike the
 * Admin gate's tolerance for a not-yet-created `admins` table: this feature ships
 * with its migration, and a Panel that quietly reported "0 pending" because the
 * schema is behind would be worse than one that fails loudly at the operator.
 */
export async function countPendingPhotos(): Promise<number> {
  const { count, error } = await createServiceClient()
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .eq("photo_state", "pending");
  if (error) throw error;
  return count ?? 0;
}

/**
 * The queue itself: pending photos oldest-first, each with the uploader's name
 * and delegation and a signed URL to judge it by. Oldest-first is by how long the
 * photo has been waiting (`photo_updated_at`, stamped by the database whenever the
 * photo changes), not by how old the account is — see the migration.
 *
 * The URLs are signed in ONE call for the whole page rather than per item; an
 * object that fails to sign leaves that item's `url` null instead of failing the
 * page, so one broken upload can never take the queue down with it.
 */
export async function listPendingPhotos(): Promise<PendingPhoto[]> {
  const service = createServiceClient();

  const { data, error } = await service
    .from("profiles")
    .select("id, display_name, delegation, photo_path, photo_updated_at")
    .eq("photo_state", "pending")
    .order("photo_updated_at", { ascending: true })
    .limit(QUEUE_PAGE_SIZE);
  if (error) throw error;

  const rows = data ?? [];
  if (rows.length === 0) return [];

  const { data: signed } = await service.storage
    .from(PHOTO_BUCKET)
    .createSignedUrls(
      rows.map((row) => row.photo_path),
      QUEUE_URL_TTL_SECONDS,
    );
  const urlByPath = new Map(
    (signed ?? [])
      .filter((entry) => entry.path && entry.signedUrl)
      .map((entry) => [entry.path as string, entry.signedUrl]),
  );

  return rows.map((row) => ({
    userId: row.id,
    displayName: row.display_name,
    delegation: row.delegation,
    url: urlByPath.get(row.photo_path) ?? null,
    stamp: row.photo_updated_at,
  }));
}

/**
 * What a moderation act did:
 *   - `applied`      — the photo the Admin reviewed is approved, or rejected and
 *                      its file deleted;
 *   - `stale`        — nothing was applied: that photo is no longer the pending
 *                      one (replaced, or already reviewed in another tab);
 *   - `file-kept`    — reject only: the state is rejected, so the photo is out of
 *                      sight of everyone, but the file could not be deleted and is
 *                      still in the bucket. The one outcome that needs the
 *                      operator's attention.
 */
export type ModerationOutcome = "applied" | "stale" | "file-kept";

/**
 * Move the reviewed photo out of 'pending' — the single write both acts are built
 * on, and the only thing standing between a decision and the wrong photo.
 *
 * The whole guard is in the three `eq`s: the row must still be that athlete's,
 * still pending, and still carrying the stamp the queue rendered. A photo replaced
 * since then has a new stamp (the database stamps every upload), so the update
 * matches nothing and the caller learns the decision is stale instead of applying
 * it to an image nobody reviewed. One statement, so there is no window between
 * checking and writing.
 *
 * Returns the claimed row's photo path, or null when nothing was claimed.
 */
async function claimPendingPhoto(
  photo: ReviewedPhoto,
  next: PhotoState,
): Promise<{ photo_path: string } | null> {
  const { data, error } = await createServiceClient()
    .from("profiles")
    .update({ photo_state: next })
    .eq("id", photo.userId)
    .eq("photo_state", "pending")
    .eq("photo_updated_at", photo.stamp)
    .select("photo_path")
    .maybeSingle();
  if (error) throw error;

  return data;
}

/**
 * Approve: the photo becomes visible to every athlete, and nothing else happens —
 * no notice to the owner, no other column touched (spec #57: "approve → photo goes
 * live silently"). The state flip IS the act; `resolveProfilePhoto` starts serving
 * the image to other athletes on their next render.
 */
export async function approvePendingPhoto(
  photo: ReviewedPhoto,
): Promise<ModerationOutcome> {
  return (await claimPendingPhoto(photo, "approved")) ? "applied" : "stale";
}

/**
 * Reject: the file is deleted and the state becomes rejected. `photo_path` is
 * deliberately left as it was — it is derived from the owner's id, nothing renders
 * a non-approved photo to anyone, and a re-upload overwrites the same key — so
 * blanking it would only break the (path, state) consistency the table enforces.
 * The owner's generic notice and their re-upload slot key off the rejected state
 * and are already live (issue #36); nothing here tells them anything more.
 *
 * State first, file second, and claiming the row is what makes that safe: a photo
 * replaced a moment ago fails the claim and keeps its file. The reverse order would
 * delete first and discover the mismatch afterwards, with nothing to put back. A
 * file that survives its state flip is reported (`file-kept`) rather than swallowed
 * — it is invisible in the app either way, but "content I judged unacceptable does
 * not sit in storage" (spec #57) is the point of rejecting rather than hiding, so
 * the operator is told to finish the job by hand, which is what ADR 0001 keeps the
 * Supabase dashboard for: inspection and emergencies, never routine moderation.
 */
export async function rejectPendingPhoto(
  photo: ReviewedPhoto,
): Promise<ModerationOutcome> {
  const claimed = await claimPendingPhoto(photo, "rejected");
  if (!claimed) return "stale";

  const { error } = await createServiceClient()
    .storage.from(PHOTO_BUCKET)
    .remove([claimed.photo_path]);

  return error ? "file-kept" : "applied";
}
