-- Calculate the collectible balance directly in the settlement RPC. This
-- preserves chronological FIFO semantics and avoids relying on an
-- security_invoker view from a SECURITY DEFINER function.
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
    select sale_row.shop_id as event_shop_id,
           sale_row.sold_at as event_at,
           sale_row.id::text as event_key,
           sale_row.total_amount::numeric as amount,
           'sale'::text as event_type
    from public.sales as sale_row
    where sale_row.shop_id = v_shop_id and sale_row.voided_at is null
    union all
    select return_row.shop_id, return_row.returned_at,
           return_row.id::text, -return_row.total_loss::numeric,
           'return'::text
    from public.returns as return_row
    where return_row.shop_id = v_shop_id and return_row.voided_at is null
    union all
    select payment_row.shop_id, payment_row.paid_at,
           payment_row.id::text, -payment_row.amount::numeric,
           'payment'::text
    from public.payments as payment_row
    where payment_row.shop_id = v_shop_id and payment_row.voided_at is null
    union all
    select settlement_row.shop_id, settlement_row.settled_at,
           settlement_row.id::text, -settlement_row.settled_amount::numeric,
           'settlement'::text
    from public.outstanding_settlements as settlement_row
    where settlement_row.shop_id = v_shop_id
  ), running as (
    select event_row.event_at,
           event_row.event_key,
           event_row.event_type,
           event_row.amount,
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

grant execute on function private.admin_settle_outstanding_idempotent(uuid,numeric,text,text) to authenticated;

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
grant execute on function public.settle_outstanding_idempotent(uuid,numeric,text,text) to authenticated;
