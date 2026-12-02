-- Loans page failed with "canceling statement due to statement timeout".
-- Every admin_all policy used `is_admin()` directly, so Postgres ran it once
-- per row (100k+ times for loan_summary via loan_penalty_held), taking the
-- query from ~0.45s to ~2.8s+ and past the 8s limit when the DB is busy.
-- `(select is_admin())` is evaluated once per query. Same rule, same security.
do $$
declare t text;
begin
  for t in
    select tablename from pg_policies
    where schemaname = 'public' and policyname = 'admin_all'
  loop
    execute format(
      'alter policy admin_all on public.%I using ((select public.is_admin())) with check ((select public.is_admin()))',
      t);
  end loop;
end $$;
