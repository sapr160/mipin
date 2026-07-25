import { getTranslations } from "next-intl/server";
import { signOut } from "@/app/actions/auth";
import { DeleteAccountConfirm } from "@/components/auth/DeleteAccountConfirm";
import { CONTACT_EMAIL } from "@/lib/contact";

/**
 * The Suspension wall (domain term): what a banned athlete sees instead of the app
 * (issue #61 / spec #57 user stories 22–23). Rendered by the Shell layout in place
 * of its children whenever an active ban exists, so it covers every logged-in
 * surface — every tab, every deep link, a stale tab's next navigation — with one
 * check in one place. The session stays alive; the wall simply never lets it past.
 *
 * Bilingual, unlike the Panel that applies the ban: this is an athlete-facing
 * screen and the athlete may be reading in either language.
 *
 * It says that the account is suspended and where to appeal, and nothing else. Not
 * why, not who reported it, not what the Admin wrote down — the note lives on a
 * table no client can read, and a wall that argued its case would only invite the
 * argument. The appeal address is the same one the legal pages give.
 *
 * Two acts beyond the appeal, and the same two the Age wall carries for the same
 * reason: sign out, so the device isn't locked to the suspended account, and delete
 * this account, because this screen IS the whole app for a banned athlete and the
 * privacy policy's "borra tu cuenta y tus datos cuando quieras desde la propia
 * aplicación" cannot be a promise kept only for athletes in good standing. Deleting
 * takes the account and leaves the ban: moderation evidence survives its subject by
 * construction (ADR 0004), which is exactly why offering this costs nothing.
 */
export async function SuspensionWall() {
  const t = await getTranslations("SuspensionWall");
  const auth = await getTranslations("Auth");
  const account = await getTranslations("Profile");

  return (
    <main
      data-testid="suspension-wall"
      className="flex min-h-full flex-1 flex-col items-center justify-center gap-4 px-6 py-24 text-center"
    >
      <h1 className="max-w-md text-2xl font-semibold tracking-tight sm:text-3xl">
        {t("title")}
      </h1>
      <p className="max-w-md text-lg text-zinc-600 dark:text-zinc-400">
        {t("body")}
      </p>

      <p className="max-w-md text-base text-zinc-600 dark:text-zinc-400">
        {t("appeal")}{" "}
        <a
          href={`mailto:${CONTACT_EMAIL}`}
          data-testid="suspension-appeal"
          className="font-medium text-zinc-900 underline underline-offset-4 transition-colors hover:text-zinc-600 dark:text-zinc-100 dark:hover:text-zinc-400"
        >
          {CONTACT_EMAIL}
        </a>
      </p>

      <form action={signOut} className="mt-2">
        <button
          type="submit"
          data-testid="sign-out"
          className="text-base font-medium text-zinc-900 underline underline-offset-4 transition-colors hover:text-zinc-600 dark:text-zinc-100 dark:hover:text-zinc-400"
        >
          {auth("signOut")}
        </button>
      </form>

      {/* Account deletion, armed exactly as the Age wall arms it and for the same
          structural reason: the wall is rendered by a layout, and a layout gets no
          `searchParams` to hold a `?confirmDelete=1` step in. A native disclosure
          needs no URL state and no client JS — reaching for the delete reveals the
          warning, and the summary itself becomes the way back out, so its label
          swaps to "Cancelar" while it is open. */}
      <details className="group mt-6 w-full max-w-md border-t border-zinc-200 pt-6 dark:border-zinc-800">
        <summary
          data-testid="delete-account-start"
          className="cursor-pointer list-none text-base font-medium text-red-700 underline underline-offset-4 transition-colors hover:text-red-600 dark:text-red-400 dark:hover:text-red-300 [&::-webkit-details-marker]:hidden"
        >
          <span className="group-open:hidden">{account("deleteStart")}</span>
          <span className="hidden group-open:inline">
            {account("deleteCancel")}
          </span>
        </summary>
        <div className="mt-4 flex flex-col items-center gap-3">
          <DeleteAccountConfirm origin="suspension" />
        </div>
      </details>
    </main>
  );
}
