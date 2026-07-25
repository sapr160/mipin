# mipin

Pin-exchange marketplace (core) plus swipe-matching for athletes at the Central American and Caribbean Games Santo Domingo 2026. Unofficial, free, bilingual ES (default) / EN.

## Language

### App structure

**Landing**:
The logged-out homepage — the page the QR code and share links open. Pitches both features and carries the sign-in CTA.
_Avoid_: landing page (as a separate route), splash, home

**Shell**:
The logged-in frame around every feature: header (logo, language toggle, share button), bottom tab bar, and footer. Owns the tab-badge mechanism; features plug into it.
_Avoid_: layout, chrome, nav

**Tab**:
One of the four bottom-bar destinations: Pines, Intercambios, Matches, Perfil.

**Tab badge**:
The unread count on a tab, cleared by opening the tab. Counts events newer than the tab's last-seen time; the only notification channel in the MVP.
_Avoid_: notification, alert

### Identity & profile

**Onboarded**:
A signed-in user who has completed their profile; the Shell admits only onboarded users.
_Avoid_: registered, activated, complete profile

**Age wall**:
The permanent refusal screen shown to an auth account that ever submitted an under-18 date of birth. Sticks to the account forever.
_Avoid_: age gate (that's the DOB question itself), block, ban

**WhatsApp number**:
A user's phone number, stored once and visible to no one else until both sides of a match or trade consent to reveal it.
_Avoid_: phone, contact info

### Moderation

**Admin**:
A user holding moderation privilege — a row in the `admins` table, granted by hand in the Supabase dashboard. One person holds it in the MVP: the operator who runs mipin, signed in with their normal account.
_Avoid_: moderator, staff, superuser, is_admin flag

**Panel**:
The Admin-only screens at `/admin`, outside the Shell and Spanish-only, where moderation happens. Tabs here are the Panel's own (Fotos · Reportes), not the Shell's Tabs.
_Avoid_: dashboard (that's Supabase's), admin area, back office

**Report**:
A user's flag on another user or a listing, choosing one of four canned reasons. Write-only for the reporter — no feedback loop; the admin dismisses it or acts on it.
_Avoid_: flag, complaint

**Block**:
A user-to-user act making both people invisible to each other everywhere. A personal preference, not a moderation action; the blocked person is never told.
_Avoid_: mute, hide

**Ban**:
The admin's hard removal of a user from the app. Kept as evidence even if the account is later deleted; reversible only by the admin.
_Avoid_: suspend (that's the wall's word, not the action), shadow-ban

**Suspension wall**:
The full-screen state a banned user sees on every page while banned, carrying the appeal contact email. Lifts only on unban.
_Avoid_: block screen, lockout

### Matching

**Deck**:
The athlete cards an athlete swipes through, one at a time — the default view of the Matches Tab. Shows only athletes who are mutually eligible: approved photo, preference-compatible both ways, not banned, not blocked in either direction, not already swiped (unless recycled).
_Avoid_: feed, queue, stack

**Swipe**:
One athlete's verdict on one card — a Like or a Pass. A Pass returns the card to the Deck after 3 days; a Like stands until it matches. Likes are silent and capped at 50 per day; Passes are unlimited. Only the immediately previous Swipe can be undone.
_Avoid_: vote, rating

**Match**:
The mutual state created when two athletes Like each other. Dissolved — silently, taking any reveal consent with it — by unmatch, by undoing the Like that created it, or by a Block between the pair.
_Avoid_: connection, pairing

**Consent-reveal**:
The per-Match exchange of WhatsApp numbers: each athlete independently taps "Share my WhatsApp", and only when both have consented does either see the other's number. Consent never expires and is revoked only by dissolving the Match.
_Avoid_: handoff (that's the whole WhatsApp mechanism), exchange, unlock

**Nudge**:
The line shown on a Match when the other athlete has already consented and you haven't ("[Name] already shared their WhatsApp").

**Matching-first flip**:
The interim surface state shipped with matching and reverted when pin exchange ships: the Landing pitches matching first, the pin Tabs show "próximamente", onboarding lands on Matches, and the Share prompt's message leads with matching.
_Avoid_: launch mode, phase 1

### Distribution

**Share prompt**:
The one-tap WhatsApp share carrying the pre-written bilingual message. Appears once after onboarding ("comparte con tu equipo") and persistently in the header.
_Avoid_: invite, referral

**First-touch source**:
Where a visitor first came from — `qr` or `share` — captured on their first visit and never overwritten.
_Avoid_: UTM, campaign
