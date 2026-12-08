-- Fix PL/pgSQL OUT-parameter name collisions. The RETURNS TABLE output column
-- `shop_id` is also a PL/pgSQL variable, so every reference in the function's
-- query is explicitly qualified through a CTE/table alias.
create or replace function private.driver_outstanding_balances()
returns table(
  shop_id uuid,
  shop_name text,
  owner_name text,
  address text,
  outstanding_amount numeric,
  last_transaction_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.profiles as profile_row
    where profile_row.id = (select auth.uid())
      and profile_row.role = 'driver'
  ) then
    raise exception 'Driver access required';
  end if;

  return query
  with events as (
    select sale_row.shop_id as event_shop_id,
           sale_row.sold_at as event_at,
           sale_row.id::text as event_key,
           sale_row.total_amount::numeric as amount,
           'sale'::text as event_type
    from public.sales as sale_row
    where sale_row.voided_at is null
    union all
    select return_row.shop_id, return_row.returned_at,
           return_row.id::text, -return_row.total_loss::numeric,
           'return'::text
    from public.returns as return_row
    where return_row.voided_at is null
    union all
    select payment_row.shop_id, payment_row.paid_at,
           payment_row.id::text, -payment_row.amount::numeric,
           'payment'::text
    from public.payments as payment_row
    where payment_row.voided_at is null
    union all
    select settlement_row.shop_id, settlement_row.settled_at,
           settlement_row.id::text, -settlement_row.settled_amount::numeric,
           'settlement'::text
    from public.outstanding_settlements as settlement_row
  ), running as (
    select event_row.event_shop_id,
           event_row.event_at,
           event_row.event_key,
           event_row.event_type,
           event_row.amount,
           sum(event_row.amount) over (
             partition by event_row.event_shop_id
             order by event_row.event_at, event_row.event_type, event_row.event_key
             rows between unbounded preceding and current row
           ) as cumulative_amount
    from events as event_row
  ), fifo as (
    select running_row.event_shop_id,
           greatest(
             0::numeric,
             coalesce(sum(running_row.amount), 0)
               - least(0::numeric, coalesce(min(running_row.cumulative_amount), 0))
           ) as outstanding_amount
    from running as running_row
    group by running_row.event_shop_id
  ), latest as (
    select event_row.event_shop_id, max(event_row.event_at) as last_at
    from events as event_row
    group by event_row.event_shop_id
  )
  select shop_row.id,
         shop_row.name,
         shop_row.owner_name,
         shop_row.address,
         coalesce(fifo_row.outstanding_amount, 0),
         coalesce(latest_row.last_at, 'epoch'::timestamptz)
  from public.shops as shop_row
  left join fifo as fifo_row on fifo_row.event_shop_id = shop_row.id
  left join latest as latest_row on latest_row.event_shop_id = shop_row.id
  where shop_row.is_active = true;
end;
$$;

grant execute on function private.driver_outstanding_balances() to authenticated;

create or replace function public.driver_outstanding_balances()
returns table(
  shop_id uuid,
  shop_name text,
  owner_name text,
  address text,
  outstanding_amount numeric,
  last_transaction_at timestamptz
)
language sql
security invoker
set search_path = ''
as $$
  select driver_balance.shop_id,
         driver_balance.shop_name,
         driver_balance.owner_name,
         driver_balance.address,
         driver_balance.outstanding_amount,
         driver_balance.last_transaction_at
  from private.driver_outstanding_balances() as driver_balance;
$$;

revoke all on function public.driver_outstanding_balances() from public;
grant execute on function public.driver_outstanding_balances() to authenticated;

-- Verify in SQL Editor while impersonating an authenticated driver. The
-- function intentionally rejects SQL Editor's unauthenticated postgres role.
select * from public.driver_outstanding_balances();
