-- Correct reflected FIFO balance math across admin, driver, and settlement
-- paths. Outstanding is the ending net balance less any negative balance
-- reached earlier in history; overpayments never prepay future sales.

create or replace view public.outstanding_balances
  with (security_invoker = true)
as
with events as (
  select sale_row.shop_id, sale_row.sold_at event_at, sale_row.id::text event_key,
         sale_row.total_amount::numeric amount, 'sale'::text event_type
  from public.sales as sale_row
  where sale_row.voided_at is null
  union all
  select return_row.shop_id, return_row.returned_at, return_row.id::text,
         -return_row.total_loss::numeric, 'return'::text
  from public.returns as return_row
  where return_row.voided_at is null
  union all
  select payment_row.shop_id, payment_row.paid_at, payment_row.id::text,
         -payment_row.amount::numeric, 'payment'::text
  from public.payments as payment_row
  where payment_row.voided_at is null
  union all
  select settlement_row.shop_id, settlement_row.settled_at, settlement_row.id::text,
         -settlement_row.settled_amount::numeric, 'settlement'::text
  from public.outstanding_settlements as settlement_row
), running as (
  select event_row.shop_id, event_row.event_at, event_row.event_key,
         event_row.event_type, event_row.amount,
         sum(event_row.amount) over (
           partition by event_row.shop_id
           order by event_row.event_at, event_row.event_type, event_row.event_key
           rows between unbounded preceding and current row
         ) as cumulative_amount
  from events as event_row
), fifo as (
  select running_row.shop_id,
         greatest(
           0::numeric,
           coalesce(sum(running_row.amount), 0)
             - least(0::numeric, coalesce(min(running_row.cumulative_amount), 0))
         ) as outstanding_amount
  from running as running_row
  group by running_row.shop_id
), sales_totals as (
  select sale_row.shop_id, coalesce(sum(sale_row.total_amount), 0) total_sold,
         count(*) total_transactions, max(sale_row.sold_at) last_sale_at
  from public.sales as sale_row
  where sale_row.voided_at is null
  group by sale_row.shop_id
), return_totals as (
  select return_row.shop_id, coalesce(sum(return_row.total_loss), 0) total_returned,
         max(return_row.returned_at) last_return_at
  from public.returns as return_row
  where return_row.voided_at is null
  group by return_row.shop_id
), payment_totals as (
  select payment_row.shop_id, coalesce(sum(payment_row.amount), 0) total_paid,
         max(payment_row.paid_at) last_payment_at
  from public.payments as payment_row
  where payment_row.voided_at is null
  group by payment_row.shop_id
), settlement_totals as (
  select settlement_row.shop_id,
         coalesce(sum(settlement_row.settled_amount), 0) total_settled,
         max(settlement_row.settled_at) last_settled_at
  from public.outstanding_settlements as settlement_row
  group by settlement_row.shop_id
)
select shop_row.id shop_id, shop_row.name shop_name, shop_row.owner_name,
       shop_row.phone, shop_row.address, shop_row.credit_limit,
       shop_row.is_active, shop_row.session_active, shop_row.route_order,
       coalesce(sales_row.total_sold, 0) total_sold,
       coalesce(returns_row.total_returned, 0) total_returns,
       coalesce(payments_row.total_paid, 0) total_paid,
       coalesce(settlements_row.total_settled, 0) total_settled,
       coalesce(fifo_row.outstanding_amount, 0) outstanding_amount,
       coalesce(sales_row.total_transactions, 0) total_transactions,
       sales_row.last_sale_at, payments_row.last_payment_at,
       settlements_row.last_settled_at
from public.shops as shop_row
left join sales_totals as sales_row on sales_row.shop_id = shop_row.id
left join return_totals as returns_row on returns_row.shop_id = shop_row.id
left join payment_totals as payments_row on payments_row.shop_id = shop_row.id
left join settlement_totals as settlements_row on settlements_row.shop_id = shop_row.id
left join fifo as fifo_row on fifo_row.shop_id = shop_row.id
where (select private.is_admin());

grant select on public.outstanding_balances to authenticated;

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
    select 1 from public.profiles as profile_row
    where profile_row.id = (select auth.uid())
      and profile_row.role = 'driver'
  ) then
    raise exception 'Driver access required';
  end if;

  return query
  with events as (
    select sale_row.shop_id as event_shop_id, sale_row.sold_at as event_at,
           sale_row.id::text as event_key, sale_row.total_amount::numeric as amount,
           'sale'::text as event_type
    from public.sales as sale_row
    where sale_row.voided_at is null
    union all
    select return_row.shop_id, return_row.returned_at, return_row.id::text,
           -return_row.total_loss::numeric, 'return'::text
    from public.returns as return_row
    where return_row.voided_at is null
    union all
    select payment_row.shop_id, payment_row.paid_at, payment_row.id::text,
           -payment_row.amount::numeric, 'payment'::text
    from public.payments as payment_row
    where payment_row.voided_at is null
    union all
    select settlement_row.shop_id, settlement_row.settled_at, settlement_row.id::text,
           -settlement_row.settled_amount::numeric, 'settlement'::text
    from public.outstanding_settlements as settlement_row
  ), running as (
    select event_row.event_shop_id, event_row.event_at, event_row.event_key,
           event_row.event_type, event_row.amount,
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
  select shop_row.id, shop_row.name, shop_row.owner_name, shop_row.address,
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
  select driver_balance.shop_id, driver_balance.shop_name,
         driver_balance.owner_name, driver_balance.address,
         driver_balance.outstanding_amount, driver_balance.last_transaction_at
  from private.driver_outstanding_balances() as driver_balance;
$$;

revoke all on function public.driver_outstanding_balances() from public;
grant execute on function public.driver_outstanding_balances() to authenticated;

create or replace function private.admin_settle_outstanding_idempotent(
  p_shop_id uuid,
  p_amount numeric,
  p_note text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop_id uuid;
  v_outstanding numeric;
  v_id uuid;
begin
  if nullif(trim(p_idempotency_key), '') is null then
    raise exception 'Idempotency key is required';
  end if;
  if not coalesce((select private.is_admin()), false) then
    raise exception 'Admin access required';
  end if;

  select settlement_row.id into v_id
  from public.outstanding_settlements as settlement_row
  where settlement_row.idempotency_key = trim(p_idempotency_key);
  if v_id is not null then return v_id; end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Settlement amount must be greater than zero';
  end if;

  select shop_row.id into v_shop_id
  from public.shops as shop_row
  where shop_row.id = p_shop_id
  for update;
  if not found then raise exception 'Shop not found'; end if;

  with events as (
    select sale_row.shop_id as event_shop_id, sale_row.sold_at as event_at,
           sale_row.id::text as event_key, sale_row.total_amount::numeric as amount,
           'sale'::text as event_type
    from public.sales as sale_row
    where sale_row.shop_id = v_shop_id and sale_row.voided_at is null
    union all
    select return_row.shop_id, return_row.returned_at, return_row.id::text,
           -return_row.total_loss::numeric, 'return'::text
    from public.returns as return_row
    where return_row.shop_id = v_shop_id and return_row.voided_at is null
    union all
    select payment_row.shop_id, payment_row.paid_at, payment_row.id::text,
           -payment_row.amount::numeric, 'payment'::text
    from public.payments as payment_row
    where payment_row.shop_id = v_shop_id and payment_row.voided_at is null
    union all
    select settlement_row.shop_id, settlement_row.settled_at, settlement_row.id::text,
           -settlement_row.settled_amount::numeric, 'settlement'::text
    from public.outstanding_settlements as settlement_row
    where settlement_row.shop_id = v_shop_id
  ), running as (
    select event_row.event_at, event_row.event_key, event_row.event_type,
           event_row.amount,
           sum(event_row.amount) over (
             order by event_row.event_at, event_row.event_type, event_row.event_key
             rows between unbounded preceding and current row
           ) as cumulative_amount
    from events as event_row
  )
  select greatest(
    0::numeric,
    coalesce(sum(running_row.amount), 0)
      - least(0::numeric, coalesce(min(running_row.cumulative_amount), 0))
  ) into v_outstanding
  from running as running_row;
  v_outstanding := coalesce(v_outstanding, 0);

  if p_amount > v_outstanding then
    raise exception 'Settlement exceeds current outstanding balance (%).', v_outstanding;
  end if;

  begin
    insert into public.outstanding_settlements(
      shop_id, settled_amount, settled_by, notes, settled_at, idempotency_key
    ) values (
      v_shop_id, p_amount, coalesce((select auth.uid())::text, 'admin'),
      nullif(trim(p_note), ''), now(), trim(p_idempotency_key)
    ) returning id into v_id;
  exception when unique_violation then
    select settlement_row.id into v_id
    from public.outstanding_settlements as settlement_row
    where settlement_row.idempotency_key = trim(p_idempotency_key);
  end;
  if v_id is null then raise exception 'Unable to record settlement'; end if;
  return v_id;
end;
$$;

grant execute on function private.admin_settle_outstanding_idempotent(uuid,numeric,text,text)
  to authenticated;

create or replace function public.settle_outstanding_idempotent(
  p_shop_id uuid,
  p_amount numeric,
  p_note text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
begin
  return private.admin_settle_outstanding_idempotent(
    p_shop_id, p_amount, p_note, p_idempotency_key
  );
end;
$$;

revoke all on function public.settle_outstanding_idempotent(uuid,numeric,text,text) from public;
grant execute on function public.settle_outstanding_idempotent(uuid,numeric,text,text)
  to authenticated;
