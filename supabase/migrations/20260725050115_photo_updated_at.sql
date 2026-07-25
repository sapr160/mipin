-- profiles.photo_updated_at: when a photo last changed state (issue #59, spec #57).
-- Two things the admin photo queue needs, and neither is derivable from what the
-- profile-photo migrations already store:
--
--   1. ORDER. The queue is oldest-first "so that no athlete waits longer because I
--      review newest-first" (spec #57, user story 5) — i.e. by how long the photo
--      has been WAITING. profiles.created_at is the account's age, not the photo's:
--      order by it and a long-standing athlete's brand-new replacement jumps ahead
--      of a newcomer who uploaded yesterday, which is the exact unfairness the
--      story rules out. The Storage object's own mtime can't be read alongside the
--      row (different service, and a rejected object is deleted), so the row has to
--      carry the moment itself.
--
--   2. IDENTITY OF WHAT WAS REVIEWED. Approve/Reject act on a photo the admin
--      LOOKED AT, in a request that arrives seconds later. Between render and click
--      the owner can replace the photo — same row, same `<uid>/photo` path, same
--      'pending' state, different image. Nothing already on the row distinguishes
--      those two photos, so an approve would bless an unreviewed image and a reject
--      would delete one. The stamp is the version tag that closes it: the queue
--      renders it, the action requires it back, and a changed photo simply no
--      longer matches (see lib/admin/photo-queue.ts).
--
-- Not client-writable, by the same reasoning as the moderation columns it shadows:
-- the trigger below OVERWRITES whatever a writer supplies (see the ADR 0006 note
-- and 20260724170000/171000 for why a column REVOKE cannot express this here). So
-- no athlete can forge a stamp to jump the queue or to make their replacement look
-- like the photo the admin reviewed.

-- 1. The column. Nullable and null exactly when there is no photo, mirroring the
-- photo_path/photo_state pair (the profiles_photo_consistent CHECK). No CHECK
-- constraint ties it to them: the trigger below is the enforcement, and it holds
-- for every writer including the service role, which a constraint could only
-- duplicate. Idempotent, so the file stays re-runnable (ADR 0001).
alter table public.profiles
  add column if not exists photo_updated_at timestamptz;

-- 2. Backfill any photo that predates this column — the hand-moderated stopgap's
-- rows. created_at is the only "when" those rows have; it is a weak proxy, but it
-- sorts them ahead of everything uploaded after this migration, which is the
-- correct place in an oldest-first queue for photos that have already been waiting.
-- MUST run before the trigger exists: the trigger deliberately refuses to let any
-- writer move the stamp when the photo columns are unchanged, and would null this
-- one right back out.
update public.profiles
set photo_updated_at = created_at
where photo_state is not null
  and photo_updated_at is null;

-- 3. The stamp. A BEFORE trigger owns this column outright — no caller ever sets
-- it, so it cannot disagree with the photo it describes:
--
--   - the photo columns changed  → now() (or null, when the photo is being cleared);
--   - they did not              → the old stamp, whatever the writer asked for.
--
-- SECURITY INVOKER (default) is right: it needs no privilege beyond writing NEW,
-- and unlike reject_client_photo_writes it makes no decision about WHO is writing —
-- the service role's moderation writes are stamped exactly like the RPC's, because
-- both change the photo's state and both change how long it has been waiting.
-- search_path pinned empty, every name qualified.
create or replace function public.stamp_photo_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and new.photo_path is not distinct from old.photo_path
     and new.photo_state is not distinct from old.photo_state then
    new.photo_updated_at := old.photo_updated_at;
  elsif new.photo_state is null then
    new.photo_updated_at := null;
  else
    new.photo_updated_at := now();
  end if;
  return new;
end;
$$;

-- Fires after reject_client_photo_writes (triggers on the same event run in name
-- order, and 'r' < 's'), so a client write that is going to be refused is refused
-- before this one stamps anything. DROP … IF EXISTS keeps the CREATE re-runnable.
drop trigger if exists stamp_photo_updated_at on public.profiles;
create trigger stamp_photo_updated_at
  before insert or update on public.profiles
  for each row execute function public.stamp_photo_updated_at();

-- Oldest-first over the pending rows is THE query the Fotos tab runs on every
-- render (plus its count). Partial, so the index is the size of the queue rather
-- than of the athlete table.
create index if not exists profiles_photo_pending_idx
  on public.profiles (photo_updated_at)
  where photo_state = 'pending';
