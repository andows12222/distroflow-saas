-- Keep payment insert validation aligned with the chronological FIFO balance
-- returned by driver_outstanding_balances(). A lifetime SUM incorrectly lets
-- an old excess settlement erase newer debts and rejects valid collections.
create or replace function private.validate_payment_balance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_outstanding numeric;
begin
  with events as (
    select sale_row.shop_id as event_shop_id,
           sale_row.sold_at as event_at,
           sale_row.id::text as event_key,
           coalesce(sale_row.total_amount,
                    sale_row.quantity * sale_row.unit_price)::numeric as amount,
           'sale'::text as event_type
    from public.sales as sale_row
    where sale_row.shop_id = new.shop_id
      and sale_row.voided_at is null
    union all
    select return_row.shop_id,
           return_row.returned_at,
           return_row.id::text,
           -coalesce(return_row.total_loss,
                     return_row.quantity * return_row.unit_price)::numeric,
           'return'::text
    from public.returns as return_row
    where return_row.shop_id = new.shop_id
      and return_row.voided_at is null
    union all
    select payment_row.shop_id,
           payment_row.paid_at,
           payment_row.id::text,
           -payment_row.amount::numeric,
           'payment'::text
    from public.payments as payment_row
    where payment_row.shop_id = new.shop_id
      and payment_row.voided_at is null
    union all
    select settlement_row.shop_id,
           settlement_row.settled_at,
           settlement_row.id::text,
           -settlement_row.settled_amount::numeric,
           'settlement'::text
    from public.outstanding_settlements as settlement_row
    where settlement_row.shop_id = new.shop_id
  ), running as (
    select event_row.amount,
           sum(event_row.amount) over (
             order by event_row.event_at,
                      event_row.event_type,
                      event_row.event_key
             rows between unbounded preceding and current row
           ) as cumulative_amount
    from events as event_row
  )
  select greatest(
           0::numeric,
           coalesce(sum(running_row.amount), 0)
             - least(0::numeric, coalesce(min(running_row.cumulative_amount), 0))
         )
  into v_outstanding
  from running as running_row;

  v_outstanding := coalesce(v_outstanding, 0);

  if new.amount > v_outstanding then
    raise exception 'Payment exceeds current outstanding balance (%).', v_outstanding;
  end if;

  return new;
end;
$$;
