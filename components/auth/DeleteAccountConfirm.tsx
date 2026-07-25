import { getTranslations } from "next-intl/server";
import { deleteAccount, type DeleteOrigin } from "@/app/actions/account";

/**
 * The single confirmation that stands between an athlete and account deletion
 * (issue #37): the warning that states the consequence, and the button that
 * carries it out. One component because there is one deletion — Perfil and the
 * Age wall (issue #50) put the same words and the same act in front of the same
 * person, and the wall is the only screen a walled account can reach.
 *
 * What differs between the two is only how the confirmation is armed and backed
 * out of, which is why that stays at the call site: Perfil arms it with a
 * `?confirmDelete=1` GET and passes its "Cancelar" link in as `cancel`, while the
 * wall — rendered by a layout, which gets no `searchParams` — arms it with a
 * native disclosure whose own summary is the way back out.
 *
 * `origin` travels with the submission so a failure can re-render the screen the
 * athlete pressed the button on; it decides nothing else, and the account being
 * deleted is never taken from the form (see `deleteAccount`).
 */
export async function DeleteAccountConfirm({
  origin,
  cancel,
}: {
  origin: DeleteOrigin;
  cancel?: React.ReactNode;
}) {
  const t = await getTranslations("Profile");

  return (
    <>
      <p
        data-testid="delete-account-warning"
        role="alert"
        className="w-full rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-left text-sm text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200"
      >
        {t("deleteWarning")}
      </p>
      <div className="flex items-center gap-4">
        <form action={deleteAccount}>
          <input type="hidden" name="origin" value={origin} />
          <button
            type="submit"
            data-testid="delete-account-confirm"
            className="rounded-lg bg-red-600 px-6 py-2.5 text-base font-medium text-white transition-colors hover:bg-red-700"
          >
            {t("deleteConfirm")}
          </button>
        </form>
        {cancel}
      </div>
    </>
  );
}
