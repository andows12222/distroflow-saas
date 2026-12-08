-- The outstanding_balances view uses security_invoker, so callers need both
-- privileges on its source tables and RLS policies that expose admin rows.
grant usage on schema public to authenticated, service_role;
grant select on public.outstanding_balances to authenticated, service_role;
grant select on public.route_sessions to authenticated;
grant select on
  public.shops,
  public.sales,
  public.returns,
  public.payments,
  public.outstanding_settlements
to authenticated, service_role;
grant update on public.sales, public.returns, public.payments to authenticated;

alter table public.shops enable row level security;
alter table public.sales enable row level security;
alter table public.returns enable row level security;
alter table public.payments enable row level security;
alter table public.outstanding_settlements enable row level security;
alter table public.route_sessions enable row level security;

drop policy if exists "Admins can read route sessions" on public.route_sessions;
create policy "Admins can read route sessions"
  on public.route_sessions for select to authenticated
  using ((select private.is_admin()));
drop policy if exists "Drivers can read own route sessions" on public.route_sessions;
create policy "Drivers can read own route sessions"
  on public.route_sessions for select to authenticated
  using (driver_id = (select auth.uid()));

drop policy if exists "Admins can read outstanding shops" on public.shops;
create policy "Admins can read outstanding shops"
  on public.shops for select to authenticated
  using ((select private.is_admin()));

drop policy if exists "Admins can read outstanding sales" on public.sales;
create policy "Admins can read outstanding sales"
  on public.sales for select to authenticated
  using ((select private.is_admin()));

drop policy if exists "Admins can read outstanding returns" on public.returns;
create policy "Admins can read outstanding returns"
  on public.returns for select to authenticated
  using ((select private.is_admin()));

drop policy if exists "Admins can read outstanding payments" on public.payments;
create policy "Admins can read outstanding payments"
  on public.payments for select to authenticated
  using ((select private.is_admin()));

drop policy if exists "Admins can read outstanding settlements" on public.outstanding_settlements;
create policy "Admins can read outstanding settlements"
  on public.outstanding_settlements for select to authenticated
  using ((select private.is_admin()));

-- A driver editing a synced entry (including an edit queued offline and synced
-- later) may access only financial rows belonging to their own route session.
-- UPDATE also requires a matching SELECT policy under row-level security.
drop policy if exists "Drivers can read own route sales" on public.sales;
create policy "Drivers can read own route sales"
  on public.sales for select to authenticated
  using (exists (
    select 1 from public.route_sessions rs
    where rs.id = sales.session_id
      and rs.driver_id = (select auth.uid())
  ));
drop policy if exists "Drivers can update own route sales" on public.sales;
create policy "Drivers can update own route sales"
  on public.sales for update to authenticated
  using (exists (
    select 1 from public.route_sessions rs
    where rs.id = sales.session_id
      and rs.driver_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.route_sessions rs
    where rs.id = sales.session_id
      and rs.driver_id = (select auth.uid())
  ));

drop policy if exists "Drivers can read own route returns" on public.returns;
create policy "Drivers can read own route returns"
  on public.returns for select to authenticated
  using (exists (
    select 1 from public.route_sessions rs
    where rs.id = returns.session_id
      and rs.driver_id = (select auth.uid())
  ));
drop policy if exists "Drivers can update own route returns" on public.returns;
create policy "Drivers can update own route returns"
  on public.returns for update to authenticated
  using (exists (
    select 1 from public.route_sessions rs
    where rs.id = returns.session_id
      and rs.driver_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.route_sessions rs
    where rs.id = returns.session_id
      and rs.driver_id = (select auth.uid())
  ));

drop policy if exists "Drivers can read own route payments" on public.payments;
create policy "Drivers can read own route payments"
  on public.payments for select to authenticated
  using (exists (
    select 1 from public.route_sessions rs
    where rs.id = payments.session_id
      and rs.driver_id = (select auth.uid())
  ));
drop policy if exists "Drivers can update own route payments" on public.payments;
create policy "Drivers can update own route payments"
  on public.payments for update to authenticated
  using (exists (
    select 1 from public.route_sessions rs
    where rs.id = payments.session_id
      and rs.driver_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.route_sessions rs
    where rs.id = payments.session_id
      and rs.driver_id = (select auth.uid())
  ));
