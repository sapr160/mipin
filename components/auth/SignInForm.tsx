"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { AUTH_CALLBACK_PATH } from "@/lib/auth/routes";

/**
 * The one way into the app (issue #31, narrowed to Google-only by issue #54):
 * a single Google OAuth button redirecting to the callback handler.
 *
 * The email magic link that used to sit under it is gone — see ADR 0005. In
 * short: its sender was development-only, and its PKCE verifier lives in the
 * browser that requested the link, so links opened in a mail app's in-app
 * browser failed the exchange outright.
 *
 * The click is wrapped in a transition purely to disable the button while the
 * redirect is in flight, so an impatient double-tap can't fire two OAuth
 * requests. A provider error is swallowed: there is nothing useful to say
 * beyond the generic notice `/entrar` already renders on a failed callback.
 */
export function SignInForm() {
  const t = useTranslations("SignIn");
  const [isPending, startTransition] = useTransition();

  function signInWithGoogle() {
    startTransition(async () => {
      try {
        const supabase = createClient();
        await supabase.auth.signInWithOAuth({
          provider: "google",
          options: {
            redirectTo: `${window.location.origin}${AUTH_CALLBACK_PATH}`,
          },
        });
      } catch {
        // Nothing actionable client-side; the callback owns failure messaging.
      }
    });
  }

  return (
    <button
      type="button"
      data-testid="google-signin"
      onClick={signInWithGoogle}
      disabled={isPending}
      className="w-full max-w-sm rounded-lg bg-zinc-900 px-6 py-3 text-base font-medium text-white transition-colors hover:bg-zinc-700 disabled:opacity-60 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200"
    >
      {t("google")}
    </button>
  );
}
