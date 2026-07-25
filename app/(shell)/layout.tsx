import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { SuspensionWall } from "@/components/auth/SuspensionWall";
import { TabBar } from "@/components/TabBar";
import { TabBadgeProvider } from "@/components/tab-badge/TabBadgeProvider";
import { requireOnboarded } from "@/lib/auth/gate";
import { isBanned } from "@/lib/moderation/bans";

/**
 * The Shell — the permanent frame every feature ships into (spec #20 / domain
 * "Shell"): header on top, feature content in the middle, footer, and the
 * bottom-fixed tab bar overlaying the reserved `pb-16` gutter.
 *
 * The admission gate lives here, not in the proxy (spec #29 keeps the proxy
 * DB-free), and the Shell now admits only an Onboarded athlete (issue #34): no
 * session bounces to sign-in; a signed-in account without a profile row is sent
 * to onboarding (where the layout may render the Age wall). This is the exact
 * inverse of the onboarding gate, so the two can't both admit the same visitor.
 *
 * Banned athletes get the Suspension wall instead of the Shell (issue #61). One
 * check at one choke point covers every GET an athlete can make: every logged-in
 * surface is a Shell route, so the layout covers every tab and every deep link at
 * once, including a stale tab's next navigation. It is NOT the whole enforcement
 * of a ban — a Server Action runs no layout, so the mutating athlete-facing
 * actions re-check it themselves (see `isBanned`), the athlete-side twin of the
 * rule ADR 0006 states for the Panel.
 *
 * It sits AFTER the Onboarded gate because a ban follows a Report and a Report
 * names two Onboarded athletes — a banned account with no profile is not a state
 * this app can produce — so asking in the other order would only cost every
 * signed-out visitor a database round trip.
 *
 * Returning the wall rather than redirecting to it is what makes it inescapable:
 * there is no wall URL to leave, no redirect loop to break, and no route the ban
 * has to be re-checked on. The session stays alive throughout; being banned is not
 * being signed out (the athlete can still appeal, and still delete their account).
 *
 * Forced dynamic so the session/profile/ban reads and the footer's `KOFI_URL` read
 * happen per request rather than being inlined at build time.
 */
export const dynamic = "force-dynamic";

export default async function ShellLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const user = await requireOnboarded();
  if (await isBanned(user.id)) return <SuspensionWall />;

  return (
    <TabBadgeProvider>
      <div className="flex min-h-full flex-1 flex-col pb-16">
        <Header />
        <main className="flex flex-1 flex-col">{children}</main>
        <Footer />
        <TabBar />
      </div>
    </TabBadgeProvider>
  );
}
