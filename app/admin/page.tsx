import { approvePhoto, rejectPhoto } from "./actions";
import { QueueNotice } from "@/components/admin/QueueNotice";
import { QUEUE_PAGE_SIZE } from "@/lib/admin/panel";
import {
  listPendingPhotos,
  type ModerationOutcome,
  type PendingPhoto,
} from "@/lib/admin/photo-queue";
import { delegationName } from "@/lib/vocab";

/**
 * The Fotos tab — the profile-photo queue (issue #59, spec #57), and the Panel's
 * landing view because it is the work that arrives on its own. Photos waiting
 * oldest-first, each full-size with who uploaded it, and the two acts that clear
 * it: Aprobar puts the photo live for every athlete, Rechazar deletes the file and
 * hands the owner their generic "try another" notice (issue #36's, unchanged).
 *
 * Copy is hardcoded Spanish, like the rest of the Panel (spec #57), and the
 * delegation is resolved in Spanish for the same reason — the reader is the
 * operator whatever their app locale says.
 *
 * No client JS: each act is a Server Action form that re-renders this page, the
 * same all-server pattern the Perfil tab uses. Forced dynamic — the queue and its
 * count are read per request, and a cached moderation queue would be a bug.
 */
export const dynamic = "force-dynamic";

/**
 * What the Panel says when an act did not go through cleanly. Keyed by the
 * outcomes of `lib/admin/photo-queue.ts` — `satisfies` ties the keys to that
 * union, so words can only ever be written for an outcome that exists (a typo, or
 * one since retired, fails to compile). It is `Partial` because `applied` needs no
 * words, which is also why it cannot force a NEW outcome to be given any: adding
 * one that should speak and forgetting to is a gap this type does not close.
 *
 * Anything else in the URL is ignored, so a hand-typed `?notice=` can't put words
 * on the operator's screen either.
 */
const NOTICES = {
  stale:
    "No se aplicó nada: esa foto ya no era la que tenías delante. Revísala de nuevo.",
  "file-kept":
    "La foto se rechazó y ya no la ve nadie, pero el archivo no se pudo borrar. Bórralo a mano en Supabase.",
} satisfies Partial<Record<ModerationOutcome, string>>;

export default async function AdminFotosPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string }>;
}) {
  const queue = await listPendingPhotos();
  const { notice } = await searchParams;
  // `Object.hasOwn`, not `in`: `in` walks the prototype chain, so `?notice=
  // constructor` would pass the check and put a function on the operator's screen.
  const message =
    notice && Object.hasOwn(NOTICES, notice)
      ? NOTICES[notice as keyof typeof NOTICES]
      : undefined;

  return (
    <section className="flex flex-col gap-5">
      <h1 className="text-2xl font-semibold tracking-tight">Fotos</h1>

      <QueueNotice message={message} testId="admin-photo-notice" />

      {/* A capped page says so: the count on the tab is the true total, and a
          silent cut-off would read as "that's all of it". */}
      {queue.length === QUEUE_PAGE_SIZE && (
        <p
          data-testid="admin-photo-queue-truncated"
          className="text-sm text-zinc-500"
        >
          Se muestran las {QUEUE_PAGE_SIZE} más antiguas; el número de la pestaña
          es el total.
        </p>
      )}

      {queue.length === 0 ? (
        <p data-testid="admin-photo-queue-empty" className="text-zinc-500">
          No hay fotos pendientes.
        </p>
      ) : (
        <ul data-testid="admin-photo-queue" className="flex flex-col gap-6">
          {queue.map((photo) => (
            <QueuedPhoto key={photo.userId} photo={photo} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One photo awaiting review: the image at full width (it is being judged, not
 * previewed), the uploader's name and delegation for context, and the two acts.
 *
 * Both buttons submit the same form, so both carry the same "which photo" pair —
 * the owner's id and the photo's stamp. The stamp is what makes the act name the
 * image on screen rather than whatever is pending for that athlete when the click
 * lands (see `lib/admin/photo-queue.ts`).
 */
function QueuedPhoto({ photo }: { photo: PendingPhoto }) {
  return (
    <li
      data-testid="admin-photo-item"
      data-user={photo.userId}
      className="flex flex-col gap-3 rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800"
    >
      {photo.url ? (
        /* eslint-disable-next-line @next/next/no-img-element -- a private, per-request signed URL, not an optimisable static asset. */
        <img
          src={photo.url}
          alt={`Foto de ${photo.displayName}`}
          data-testid="admin-photo-image"
          className="w-full rounded-xl border border-zinc-100 object-contain dark:border-zinc-900"
        />
      ) : (
        <p
          data-testid="admin-photo-missing"
          className="rounded-xl border border-dashed border-zinc-300 px-4 py-8 text-center text-sm text-zinc-500 dark:border-zinc-700"
        >
          No se pudo cargar la imagen. Recházala para sacarla de la cola.
        </p>
      )}

      <div>
        <p className="font-semibold">{photo.displayName}</p>
        <p className="text-sm text-zinc-500">
          {delegationName(photo.delegation, "es") ?? photo.delegation}
        </p>
      </div>

      <form action={approvePhoto} className="flex gap-3">
        <input type="hidden" name="userId" value={photo.userId} />
        <input type="hidden" name="stamp" value={photo.stamp} />
        <button
          type="submit"
          data-testid="admin-photo-approve"
          className="min-h-12 flex-1 rounded-lg bg-zinc-900 px-4 text-base font-medium text-white transition-colors hover:bg-zinc-700 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Aprobar
        </button>
        <button
          type="submit"
          formAction={rejectPhoto}
          data-testid="admin-photo-reject"
          className="min-h-12 flex-1 rounded-lg border border-red-300 px-4 text-base font-medium text-red-700 transition-colors hover:bg-red-50 dark:border-red-500/40 dark:text-red-400 dark:hover:bg-red-500/10"
        >
          Rechazar
        </button>
      </form>
    </li>
  );
}
