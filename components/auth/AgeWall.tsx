import { getTranslations } from "next-intl/server";
import { signOut } from "@/app/actions/auth";
import { DeleteAccountConfirm } from "@/components/auth/DeleteAccountConfirm";

/**
 * The Age wall (domain term): the permanent refusal shown to any auth account
 * that ever submitted an under-18 date of birth (spec #29 / issue #32). Rendered
 * by the onboarding layout whenever a rejection row exists, so it sticks to the
 * account on every later visit and sign-in — it is not a retry dialog.
 *
 * Two actions, and only two (spec user story 10 plus issue #50): sign out, so the
 * device isn't locked to the refused account, and delete this account, because
 * this screen is the whole app for a walled athlete — the privacy policy's
 * "puedes borrar tu cuenta y tus datos cuando quieras desde la propia
 * aplicación" would otherwise be a promise kept only for those who got past the
 * wall, which is precisely backwards: the row this deletes holds a minor's
 * submitted date of birth. Both are Server Action forms shared with Perfil, so
 * they work without client JS.
 */
export async function AgeWall() {
  const t = await getTranslations("AgeWall");
  const auth = await getTranslations("Auth");
  const account = await getTranslations("Profile");

  return (
    <main
      data-testid="age-wall"
      className="flex min-h-full flex-1 flex-col items-center justify-center gap-4 px-6 py-24 text-center"
    >
      <h1 className="max-w-md text-2xl font-semibold tracking-tight sm:text-3xl">
        {t("title")}
      </h1>
      <p className="max-w-md text-lg text-zinc-600 dark:text-zinc-400">
        {t("body")}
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

      {/* Account deletion (issue #50): the same confirmation, the same words and
          the same act as Perfil (`DeleteAccountConfirm`) — the copy names things
          a walled account never had, but its promise is the operative one here
          too: it happens now, it can't be undone, and coming back starts from
          zero. Only the arming differs. Perfil uses a `?confirmDelete=1` GET,
          which this screen cannot: the wall is rendered by the onboarding
          *layout*, and a layout gets no `searchParams`. A native disclosure holds
          the same shape with no URL state and no client JS — reaching for the
          delete reveals the warning, and the summary itself becomes the way back
          out, so the label swaps to "Cancelar" while it is open. */}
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
          <DeleteAccountConfirm origin="wall" />
        </div>
      </details>
    </main>
  );
}
