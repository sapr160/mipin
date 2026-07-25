# Athlete-facing cross-user reads go through SECURITY DEFINER RPCs

Some athlete-facing surfaces must be computed from data the athlete's own JWT deliberately cannot see: the swipe deck needs other athletes' `show_me` (owner-only in `profiles_private`), blocks in the *other* direction (invisible by design — the silence is the feature), and active bans (`bans` has no client policies); the WhatsApp reveal needs the counterparty's number (custody promise: readable by no client). We decided these reads run as `SECURITY DEFINER` SQL functions (`get_deck`, `reveal_whatsapp`, and future kin such as pin exchange's For-you feed) called over the athlete's **own JWT**, with `auth.uid()` pinning the caller and every exclusion/consent rule enforced inside the function. This completes the access-pattern triad started by ADR 0006: own-JWT RLS for an athlete's own data, definer RPCs for cross-user athlete surfaces, service role for the Panel only.

## Considered Options

- **Plain client RLS queries** — impossible, not merely worse: no widening of policies can serve the deck without also leaking who blocked whom, who is banned, or others' preferences.
- **Service-role reads in server components** — works, but erodes ADR 0006's line that the service role is the Panel's pattern, and leaves the exclusion semantics scattered through app code holding unfiltered rows.

## Consequences

- The invariants ("a blocked athlete can never detect the block", "a number travels only when both consents exist") live in one auditable place next to the tables they guard, and are testable through PostgREST with a real user JWT — the repo's existing RLS-test style.
- State transitions with cross-table preconditions follow the same shape (`swipe`, `share_whatsapp`), so the RLS policies on `swipes`/`matches`/`match_consents` stay simple and the functions carry the business rules.
- Any new athlete surface that renders *other* people must start as a definer function; a plain client query that seems to work is a red flag, not a shortcut.
