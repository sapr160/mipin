# Admin privilege is an `admins` table; the panel acts through the service role

Issue #6 recorded "an `is_admin` boolean flag on the profiles table", but the photo-moderation lockdown (migrations `20260724170000`/`171000`) proved that pattern unsafe here: Supabase's table-wide UPDATE grant to `authenticated` subsumes column REVOKEs, and the owner-update RLS policy on `profiles` is row-scoped, so an `is_admin` column would be client-writable (self-promotion via direct PATCH) unless the reject-client-writes trigger grew a third column — and it would be readable by every authenticated user besides. Instead, admin privilege is a row in `public.admins` (FK to `auth.users`, RLS on, no client write policies, self-only SELECT), inserted by hand in the dashboard — same one-click-to-add-a-moderator spirit as #6.

The panel's data access is server-side service role, not per-table admin RLS policies: admin routes verify the session user has an `admins` row, then read and write as the service role. Two codebase facts force this — the `reject_client_photo_writes` trigger blocks *any* `authenticated`-role write to the photo columns (an admin's own JWT included; the service role is the operator path it was designed to admit), and displaying queued photos requires service-role-minted signed URLs anyway. One enforcement story instead of two.

## Consequences

- The failure point for admin *actions* moves from RLS to the server-side `admins` check — every admin route/action must run it; there is exactly one gate to get right.
- Moderation tables (reports, bans, blocks in their admin-facing parts) need no admin RLS policies, only whatever client-facing policies their features require.
- Clients (including the admin's own browser JWT) can never reach a moderation power directly through PostgREST.
