-- Make photo_updated_at move when a PENDING photo is replaced (issue #59,
-- completing 20260725050115_photo_updated_at.sql; append-only per ADR 0001).
--
-- The hole: that migration stamped on a *value* change, and replacing a pending
-- photo changes no value. set_profile_photo() writes the same canonical path and
-- the same 'pending' state it already holds, so `is distinct from` saw nothing and
-- the stamp stayed on the photo that had just been overwritten. Both jobs the
-- column exists for failed exactly then:
--
--   - the queue kept the old wait time, so a replacement held the position its
--     predecessor had earned;
--   - and worse, Approve/Reject could no longer tell the two photos apart. That is
--     the case the guard was written for: the Admin reviews photo A, the owner
--     uploads B under the same row, and the click blesses B unseen.
--
-- Fix in two halves. The RPC now says WHEN the photo arrived (it is the only thing
-- that knows a replacement happened at all), and the trigger's rule becomes about
-- WHO is writing rather than about which values moved.

-- 1. set_profile_photo(), byte-for-byte the 20260724170000 version plus the stamp.
-- Still SECURITY DEFINER (so the 171000 trigger admits its write), still hardcoding
-- 'pending' and the canonical `<uid>/photo`, still scoped by `where id = v_uid` off
-- auth.uid(); the app remains unable to reach 'approved'/'rejected'. now() is the
-- transaction's clock, so two uploads can never collide on a stamp.
create or replace function public.set_profile_photo()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'set_profile_photo requires an authenticated caller';
  end if;

  update public.profiles
  set photo_path = v_uid::text || '/photo',
      photo_state = 'pending',
      photo_updated_at = now()
  where id = v_uid;
end;
$$;

-- 2. The stamp, re-ruled. Keyed on the effective role, the same distinction
-- reject_client_photo_writes draws and for the same reason — the photo columns have
-- exactly two legitimate writers (the definer RPC and the operator/service role),
-- and neither is a client:
--
--   - a CLIENT (authenticated/anon) can never move the stamp. It writes the photo
--     columns through the RPC or not at all, and a stamp it could set by direct
--     PATCH would let an athlete jump the queue, or dress a swapped photo up as the
--     one the Admin reviewed — the guard's whole point;
--   - a TRUSTED writer stamps now() when it touches the photo: either the columns
--     changed (an upload after rejection, an approve, a reject) or it asked for a
--     new stamp by writing one (the RPC's replacement case above);
--   - a write that leaves the photo alone leaves the stamp alone, so unrelated
--     service-role edits to a profile don't reshuffle the queue;
--   - and no photo means no stamp, keeping it null exactly when path/state are.
--
-- SECURITY INVOKER (default) is load-bearing here now: like the reject trigger, it
-- must observe the REAL invoking role, not an owner. search_path pinned empty.
create or replace function public.stamp_photo_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.photo_updated_at := case when tg_op = 'UPDATE' then old.photo_updated_at end;
  elsif new.photo_state is null then
    new.photo_updated_at := null;
  elsif tg_op = 'INSERT'
     or new.photo_path is distinct from old.photo_path
     or new.photo_state is distinct from old.photo_state
     or new.photo_updated_at is distinct from old.photo_updated_at then
    new.photo_updated_at := now();
  end if;
  return new;
end;
$$;
