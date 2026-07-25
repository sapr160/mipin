# Google OAuth is the only sign-in path; the no-fallback risk is accepted for MVP

The email magic link is removed (issue #54), leaving one way into the app. It failed on two counts that a fix would only have deferred: Supabase's built-in SMTP is documented as development-only and heavily rate-limited, so real signup volume needed custom SMTP provisioned and maintained; and the PKCE verifier lives in the browser that requested the link, so an athlete who requests a link on their phone and opens it in a mail app's in-app browser fails the exchange. That second failure was observed live on `mipin.vercel.app` during the #39 smoke test. Dropping the path removes both work items, a whole class of failure, and the app's only transactional email — account deletion (#37 / #50) is already self-serve in-app, so mipin now sends no email at all.

The known cost is that **there is no backstop**: if Google OAuth breaks — an expired secret, a consent-screen problem, a misconfiguration — nobody can sign in, including the operator. That risk is explicitly accepted for MVP rather than hedged with a second provider; adding Apple or Facebook is a deliberate later decision, not a scheduled follow-up.

## Consequences

- Athletes without a Google account cannot sign in at all. Android dominance across the region makes this a small group, but it is not empty — Apple-ID-only and Facebook-only athletes are turned away by design.
- A Google OAuth outage is a total sign-in outage with no operator override. Recovery is reconfiguring the provider, not switching lanes; the operator should treat the Google credentials in both Supabase projects as launch-critical config.
- The Email provider in Supabase Authentication → Providers can be turned off **in production only**. It must stay enabled in `mipin-test`: the Playwright auth fixture mints every session with `signInWithPassword` (`e2e/support/auth.ts`), so disabling it there fails the whole authed suite. Existing accounts are unaffected either way — including the email-signup account created during the #39 smoke test, which keeps its row but loses its way back in.
- `/auth/callback` still exchanges a PKCE `code` and is unchanged; it now serves OAuth only.
- Two follow-ups from #39 are cancelled, not deferred: custom SMTP provisioning, and the `{{ .TokenHash }}` / `verifyOtp` migration.
