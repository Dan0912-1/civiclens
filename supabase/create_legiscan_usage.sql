-- LegiScan month-to-date query count (2027-01-01).
--
-- LegiScan allows about 10,000 queries per calendar month on our one key.
-- The backend used to count them in memory only, so every deploy reset the
-- count and nothing could stop background jobs from spending the allowance
-- students' searches depend on. api/legiscanBudget.js now adds its calls here
-- in batches (every 25 calls, every minute, and on shutdown).
--
-- One row per UTC month, e.g. '2027-01'.
--
-- Read by GET /api/admin/quota and /api/admin/stats (ADMIN_SECRET).
-- Run this once in the Supabase SQL editor. Idempotent. Until it is run, the
-- backend falls back to its in-memory count; it picks the table up within a
-- minute of this being run, with no restart.

create table if not exists legiscan_usage (
  month       text        primary key check (month ~ '^\d{4}-\d{2}$'),
  calls       integer     not null default 0 check (calls >= 0),
  updated_at  timestamptz not null default now()
);

-- Service role (the Railway backend) bypasses RLS. No anon/authenticated
-- policies, so the public API keys can neither read nor write this table.
alter table legiscan_usage enable row level security;
revoke all on table legiscan_usage from anon, authenticated;
grant select, insert, update on table legiscan_usage to service_role;

-- Adds p_delta and returns the month's new total in one atomic statement, so
-- two processes can't overwrite each other's count. p_delta = 0 reads it.
create or replace function add_legiscan_usage(p_month text, p_delta integer)
returns integer
language sql
security invoker
set search_path = public
as $$
  insert into legiscan_usage as u (month, calls)
  values (p_month, p_delta)
  on conflict (month) do update
    set calls = u.calls + excluded.calls, updated_at = now()
  returning u.calls;
$$;

revoke execute on function add_legiscan_usage(text, integer) from public, anon, authenticated;
grant execute on function add_legiscan_usage(text, integer) to service_role;

-- Optional: LegiScan queries already spent this month, from before this table
-- existed, are not in the count. To add them (say 400):
-- select add_legiscan_usage('2027-01', 400);
