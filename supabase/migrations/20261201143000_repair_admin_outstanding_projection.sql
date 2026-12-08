-- Reassert the admin outstanding projection after the permission repair.
-- The view remains invoker-security so RLS is enforced for every caller.
-- Admin rows are not restricted to active shops: archived shops can still
-- carry a legitimate outstanding balance and must remain visible to admins.

create or replace view public.outstanding_balances
  with (security_invoker = true)
as
with sales_totals as (
  select shop_id, coalesce(sum(total_amount), 0) total_sold,
         count(*) total_transactions, max(sold_at) last_sale_at
  from public.sales
  where voided_at is null
  group by shop_id
), return_totals as (
  select shop_id, coalesce(sum(total_loss), 0) total_returned,
         max(returned_at) last_return_at
  from public.returns
  where voided_at is null
  group by shop_id
), payment_totals as (
  select shop_id, coalesce(sum(amount), 0) total_paid,
         max(paid_at) last_payment_at
  from public.payments
  where voided_at is null
  group by shop_id
), settlement_totals as (
  select shop_id, coalesce(sum(settled_amount), 0) total_settled,
         max(settled_at) last_settled_at
  from public.outstanding_settlements
  group by shop_id
)
select s.id shop_id, s.name shop_name, s.owner_name, s.phone, s.address,
       s.credit_limit, s.is_active, s.session_active, s.route_order,
       coalesce(st.total_sold, 0) total_sold,
       coalesce(rt.total_returned, 0) total_returns,
       coalesce(pt.total_paid, 0) total_paid,
       coalesce(xt.total_settled, 0) total_settled,
       greatest(0::numeric,
         coalesce(st.total_sold, 0) - coalesce(rt.total_returned, 0)
         - coalesce(pt.total_paid, 0) - coalesce(xt.total_settled, 0)
       ) outstanding_amount,
       coalesce(st.total_transactions, 0) total_transactions,
       st.last_sale_at, pt.last_payment_at, xt.last_settled_at
from public.shops s
left join sales_totals st on st.shop_id = s.id
left join return_totals rt on rt.shop_id = s.id
left join payment_totals pt on pt.shop_id = s.id
left join settlement_totals xt on xt.shop_id = s.id
where (select private.is_admin());

grant usage on schema public to authenticated;
grant select on public.outstanding_balances to authenticated;
grant select on public.shops, public.sales, public.returns,
  public.payments, public.outstanding_settlements to authenticated;

alter table public.shops enable row level security;
alter table public.sales enable row level security;
alter table public.returns enable row level security;
alter table public.payments enable row level security;
alter table public.outstanding_settlements enable row level security;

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

-- Verification query for Supabase SQL Editor. Do not query the protected view
-- here: SQL Editor has no auth.uid(), so private.is_admin() is false by design.
with balances as (
  select s.id,
    greatest(0::numeric,
      coalesce((select sum(total_amount) from public.sales x
        where x.shop_id = s.id and x.voided_at is null), 0)
      - coalesce((select sum(total_loss) from public.returns x
        where x.shop_id = s.id and x.voided_at is null), 0)
      - coalesce((select sum(amount) from public.payments x
        where x.shop_id = s.id and x.voided_at is null), 0)
      - coalesce((select sum(settled_amount)
        from public.outstanding_settlements x where x.shop_id = s.id), 0)
    ) as outstanding_amount
  from public.shops s
)
select count(*) as rows,
       count(*) filter (where outstanding_amount > 0) as rows_with_debt,
       coalesce(sum(outstanding_amount)
         filter (where outstanding_amount > 0), 0) as total_outstanding
from balances;
