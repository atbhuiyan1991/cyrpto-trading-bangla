-- Per-user exit levels. NULL = default (1R, 1.5R, 50%, 2R).
alter table public.user_exit_manager
  add column if not exists be_r numeric check (be_r between 0.2 and 5),
  add column if not exists partial_r numeric check (partial_r between 0.3 and 10),
  add column if not exists partial_pct numeric check (partial_pct between 10 and 90),
  add column if not exists trail_r numeric check (trail_r between 0.5 and 20);
