-- Tab-badge persistence (issue #38, spec #29 / domain "Tab badge"). Append-only
-- over the profiles migration per ADR 0001 — never edit a pushed file.
--
-- Two seen-at timestamps on the owner-only private row, one per badged Tab. A Tab
-- badge counts events newer than the Tab's last-seen time, so these are the marks
-- clusters 4 (Intercambios: proposal received / accepted) and 6 (Matches: new
-- match / consent reveal) will count their real events against. Only Intercambios
-- and Matches are badged; Pines and Perfil get no column because they carry no
-- badge.
--
-- NOT NULL DEFAULT now() is the "new athletes start at zero unread" rule: the row
-- is created with the profile, so its marks begin at profile-creation time and
-- nothing that happened before it can ever count as unread. (Existing rows take
-- the migration's timestamp, which is the same guarantee applied late.) Both are
-- idempotent, like the whatsapp column before them.
alter table public.profiles_private
  add column if not exists intercambios_seen_at timestamptz not null default now(),
  add column if not exists matches_seen_at timestamptz not null default now();

-- mark_tab_seen: the write behind the `markTabSeen(tab)` server action, the third
-- sibling of create_profile()/update_profile(). SECURITY INVOKER (default) so the
-- UPDATE runs as the caller and the owner-update policy on profiles_private
-- authorises it; the id is auth.uid(), never a parameter, so a caller can only
-- ever clear their own badge — passing someone else's id is not expressible.
--
-- The tab name maps to a column here rather than being interpolated by the app, so
-- the two-badged-Tabs rule is enforced in the database too: any other value raises
-- instead of silently writing nothing. Stamping with now() (transaction time) also
-- keeps the mark on the database's clock, which is the same clock the future count
-- fetchers will compare event timestamps against — a client-supplied timestamp
-- could skew either way and hide or resurrect events.
--
-- search_path is pinned empty and every name schema-qualified, the recommended
-- hardening for a database function.
create or replace function public.mark_tab_seen(p_tab text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'mark_tab_seen requires an authenticated caller';
  end if;

  if p_tab = 'intercambios' then
    update public.profiles_private
    set intercambios_seen_at = now()
    where id = v_uid;
  elsif p_tab = 'matches' then
    update public.profiles_private
    set matches_seen_at = now()
    where id = v_uid;
  else
    raise exception 'mark_tab_seen: % is not a badged tab', p_tab;
  end if;
end;
$$;
