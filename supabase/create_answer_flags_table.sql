-- Flagged "Ask about this bill" answers (2026-11-28).
--
-- POST /api/answer-flags writes here (api/server.js) when a reader taps
-- "Flag this answer" under an Ask CapitolKey reply (src/components/BillQA.jsx).
-- GET /api/admin/answer-flags reads it for the admin dashboard.
--
-- These are the only bill questions CapitolKey keeps: a question nobody flags
-- is never saved. The Privacy policy promises flagged answers aren't linked to
-- a name, email, or account and are deleted after one year, so:
--   - there is deliberately no user_id, email, or IP column
--   - a nightly pg_cron job deletes rows older than one year
--
-- Idempotent: safe to re-run.

create table if not exists public.answer_flags (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  reason            text not null check (reason in ('takes_a_side', 'inaccurate', 'other')),
  reply_kind        text not null check (char_length(reply_kind) <= 32),
  personalized      boolean not null default false,
  -- 'US' for federal bills, the state code otherwise.
  bill_jurisdiction text not null check (char_length(bill_jurisdiction) between 2 and 4),
  -- Congress number for federal bills ("119"), session for state bills.
  bill_session      text check (char_length(bill_session) <= 40),
  bill_type         text not null check (char_length(bill_type) <= 16),
  bill_number       text not null check (char_length(bill_number) <= 16),
  bill_title        text check (char_length(bill_title) <= 300),
  question          text not null check (char_length(question) between 1 and 300),
  answer            text not null check (char_length(answer) between 1 and 1200),
  quote             text check (char_length(quote) <= 600),
  page_path         text check (char_length(page_path) <= 300)
);

create index if not exists answer_flags_created_at_idx
  on public.answer_flags (created_at desc);

-- Backend-only, like feedback: RLS on with no policies, and no grants for the
-- client roles, so a leaked anon key can neither read nor spam it. The
-- service key the backend uses bypasses RLS.
alter table public.answer_flags enable row level security;
revoke all on table public.answer_flags from anon, authenticated;

-- One-year retention, as the Privacy policy promises. Same 03:07 UTC slot as
-- the jobs in schedule_retention_cron.sql.
create extension if not exists pg_cron;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'answer_flags_retention_cleanup') then
    perform cron.unschedule('answer_flags_retention_cleanup');
  end if;
end $$;

select cron.schedule(
  'answer_flags_retention_cleanup',
  '7 3 * * *',
  $cron$delete from public.answer_flags where created_at < now() - interval '1 year';$cron$
);
