-- Allocate payments, returns, and settlements against debt in event order.
-- The reflected balance is cumulative net less its lowest prior cumulative
-- value, floored at zero. This prevents an old excess settlement from
-- pre-paying future debt.
create or replace view public.outstanding_balances
  with (security_invoker = true)
as
with events as (
  select shop_id, sold_at event_at, id::text event_key,
         total_amount::numeric amount, 'sale'::text event_type
  from public.sales where voided_at is null
  union all
  select shop_id, returned_at, id::text, -total_loss::numeric, 'return'
  from public.returns where voided_at is null
  union all
  select shop_id, paid_at, id::text, -amount::numeric, 'payment'
  from public.payments where voided_at is null
  union all
  select shop_id, settled_at, id::text, -settled_amount::numeric, 'settlement'
  from public.outstanding_settlements
), running as (
  select shop_id, event_at, event_key, event_type, amount,
         sum(amount) over (partition by shop_id order by event_at, event_type, event_key
           rows between unbounded preceding and current row) cumulative_amount
  from events
), fifo as (
  select shop_id,
         greatest(0::numeric, coalesce(sum(amount), 0)
           - least(0::numeric, coalesce(min(cumulative_amount), 0))) outstanding_amount
  from running group by shop_id
), sales_totals as (
  select shop_id, coalesce(sum(total_amount),0) total_sold,
         count(*) total_transactions, max(sold_at) last_sale_at
  from public.sales where voided_at is null group by shop_id
), return_totals as (
  select shop_id, coalesce(sum(total_loss),0) total_returned,
         max(returned_at) last_return_at
  from public.returns where voided_at is null group by shop_id
), payment_totals as (
  select shop_id, coalesce(sum(amount),0) total_paid, max(paid_at) last_payment_at
  from public.payments where voided_at is null group by shop_id
), settlement_totals as (
  select shop_id, coalesce(sum(settled_amount),0) total_settled,
         max(settled_at) last_settled_at
  from public.outstanding_settlements group by shop_id
)
select s.id shop_id, s.name shop_name, s.owner_name, s.phone, s.address,
       s.credit_limit, s.is_active, s.session_active, s.route_order,
       coalesce(st.total_sold,0) total_sold,
       coalesce(rt.total_returned,0) total_returns,
       coalesce(pt.total_paid,0) total_paid,
       coalesce(xt.total_settled,0) total_settled,
       coalesce(f.outstanding_amount,0) outstanding_amount,
       coalesce(st.total_transactions,0) total_transactions,
       st.last_sale_at, pt.last_payment_at, xt.last_settled_at
from public.shops s
left join sales_totals st on st.shop_id=s.id
left join return_totals rt on rt.shop_id=s.id
left join payment_totals pt on pt.shop_id=s.id
left join settlement_totals xt on xt.shop_id=s.id
left join fifo f on f.shop_id=s.id
where (select private.is_admin());

grant select on public.outstanding_balances to authenticated;

create or replace function private.driver_outstanding_balances()
returns table(shop_id uuid, shop_name text, owner_name text, address text,
              outstanding_amount numeric, last_transaction_at timestamptz)
language plpgsql security definer set search_path=''
as $$
begin
  if not exists (select 1 from public.profiles p
                 where p.id=(select auth.uid()) and p.role='driver') then
    raise exception 'Driver access required';
  end if;
  return query
  with events as (
    select s.shop_id, s.sold_at event_at, s.id::text event_key,
           s.total_amount::numeric amount, 'sale'::text event_type
    from public.sales s where s.voided_at is null
    union all
    select r.shop_id, r.returned_at, r.id::text, -r.total_loss::numeric, 'return'
    from public.returns r where r.voided_at is null
    union all
    select p.shop_id, p.paid_at, p.id::text, -p.amount::numeric, 'payment'
    from public.payments p where p.voided_at is null
    union all
    select os.shop_id, os.settled_at, os.id::text, -os.settled_amount::numeric, 'settlement'
    from public.outstanding_settlements os
  ), running as (
    select e.*, sum(e.amount) over (partition by e.shop_id
      order by e.event_at,e.event_type,e.event_key
      rows between unbounded preceding and current row) cumulative_amount
    from events e
  ), fifo as (
    select shop_id, greatest(0::numeric,coalesce(sum(amount),0)
      -least(0::numeric,coalesce(min(cumulative_amount),0))) outstanding_amount
    from running group by shop_id
  ), latest as (
    select shop_id,max(event_at) last_at from events group by shop_id
  )
  select sh.id,sh.name,sh.owner_name,sh.address,coalesce(f.outstanding_amount,0),
         coalesce(l.last_at,'epoch'::timestamptz)
  from public.shops sh left join fifo f on f.shop_id=sh.id
  left join latest l on l.shop_id=sh.id
  where sh.is_active=true;
end; $$;

grant execute on function private.driver_outstanding_balances() to authenticated;

create or replace function public.driver_outstanding_balances()
returns table(shop_id uuid, shop_name text, owner_name text, address text,
              outstanding_amount numeric, last_transaction_at timestamptz)
language sql security invoker set search_path=''
as $$ select * from private.driver_outstanding_balances(); $$;
revoke all on function public.driver_outstanding_balances() from public;
grant execute on function public.driver_outstanding_balances() to authenticated;

-- Verify Shop B and totals in SQL Editor (adjust name only if it was renamed).
with events as (
  select s.shop_id,s.sold_at event_at,s.id::text event_key,s.total_amount::numeric amount,'sale'::text event_type
    from public.sales s where s.voided_at is null
  union all
  select r.shop_id,r.returned_at,r.id::text,-r.total_loss::numeric,'return'
    from public.returns r where r.voided_at is null
  union all
  select p.shop_id,p.paid_at,p.id::text,-p.amount::numeric,'payment'
    from public.payments p where p.voided_at is null
  union all
  select x.shop_id,x.settled_at,x.id::text,-x.settled_amount::numeric,'settlement'
    from public.outstanding_settlements x
), running as (
  select e.*,sum(amount) over(partition by shop_id order by event_at,event_type,event_key
    rows between unbounded preceding and current row) cumulative_amount from events e
), balances as (
  select shop_id,greatest(0::numeric,sum(amount)-least(0::numeric,min(cumulative_amount))) outstanding
  from running group by shop_id
)
select s.name,coalesce(b.outstanding,0) outstanding
from public.shops s left join balances b on b.shop_id=s.id
where s.name='Shop B'
union all
select 'ALL SHOPS',coalesce(sum(outstanding),0)
from balances;
