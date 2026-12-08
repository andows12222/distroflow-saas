-- Atomically record a driver's complete sale decision and enforce the shop's
-- credit limit against the live FIFO balance while holding the shop row lock.
create table if not exists private.driver_sale_entry_receipts (
  entry_id uuid primary key,
  driver_id uuid not null,
  shop_id uuid not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

revoke all on private.driver_sale_entry_receipts from public, anon, authenticated;

create or replace function public.record_driver_sale_entry(
  p_entry_id uuid,
  p_shop_id uuid,
  p_session_id uuid,
  p_operations jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_driver_id uuid := (select auth.uid());
  v_credit_limit numeric;
  v_before numeric;
  v_after numeric;
  v_operation jsonb;
  v_table text;
  v_local_id text;
  v_remote_id uuid;
  v_result jsonb := '[]'::jsonb;
  v_receipt private.driver_sale_entry_receipts%rowtype;
begin
  if v_driver_id is null or not exists (
    select 1 from public.profiles p
    where p.id = v_driver_id and p.role = 'driver'
  ) then
    raise exception 'Driver access required';
  end if;

  if jsonb_typeof(p_operations) <> 'array' or jsonb_array_length(p_operations) = 0 then
    raise exception 'Sale entry must contain at least one operation';
  end if;

  -- This lock is acquired in its own statement before ledger writes, so a
  -- concurrent entry obtains a fresh READ COMMITTED snapshot after waiting.
  select public.shops.credit_limit into v_credit_limit
  from public.shops where public.shops.id = p_shop_id for update;
  if not found then raise exception 'Shop not found'; end if;

  select r.* into v_receipt
  from private.driver_sale_entry_receipts r where r.entry_id = p_entry_id;
  if found then
    if v_receipt.driver_id <> v_driver_id or v_receipt.shop_id <> p_shop_id then
      raise exception 'Sale entry id is already in use';
    end if;
    return v_receipt.result;
  end if;

  if not exists (
    select 1 from public.route_sessions rs
    where rs.id = p_session_id and rs.driver_id = v_driver_id and rs.status = 'active'
  ) then
    raise exception 'Route session is not active or does not belong to this driver';
  end if;

  select coalesce(b.outstanding_amount, 0) into v_before
  from private.driver_outstanding_balances() b where b.shop_id = p_shop_id;
  v_before := coalesce(v_before, 0);

  perform set_config('app.atomic_driver_sale_entry', 'on', true);
  -- Stable ordering ensures sales exist before the payment validator evaluates
  -- a cash/partial payment, while returns are included in the same transaction.
  for v_operation in
    select op.value from jsonb_array_elements(p_operations) op(value)
    order by case op.value->>'table_name' when 'sales' then 1 when 'returns' then 2 when 'payments' then 3 else 9 end
  loop
    v_table := v_operation->>'table_name';
    v_local_id := nullif(v_operation->>'local_id', '');
    if v_table not in ('sales', 'returns', 'payments') or v_local_id is null then
      raise exception 'Invalid financial operation';
    end if;
    if v_operation->>'operation' not in ('insert', 'update') then
      raise exception 'Invalid sale entry operation';
    end if;
    if nullif(v_operation->>'session_id', '')::uuid is distinct from p_session_id
       or nullif(v_operation->>'shop_id', '')::uuid is distinct from p_shop_id then
      raise exception 'All sale entry rows must use the authorized shop and route session';
    end if;

    if v_operation->>'operation' = 'insert' then
      if v_table = 'sales' then
        insert into public.sales(session_id, shop_id, product_id, quantity, unit_price, total_amount, sold_at, local_id)
        values (p_session_id, p_shop_id, (v_operation->>'product_id')::uuid,
          (v_operation->>'quantity')::integer, (v_operation->>'unit_price')::numeric,
          coalesce((v_operation->>'total_amount')::numeric,
            (v_operation->>'quantity')::numeric * (v_operation->>'unit_price')::numeric),
          coalesce((v_operation->>'sold_at')::timestamptz, now()), v_local_id)
        returning id into v_remote_id;
      elsif v_table = 'returns' then
        insert into public.returns(session_id, shop_id, product_id, quantity, unit_price, reason, returned_at, local_id)
        values (p_session_id, p_shop_id, (v_operation->>'product_id')::uuid,
          (v_operation->>'quantity')::integer, (v_operation->>'unit_price')::numeric,
          coalesce(v_operation->>'reason', 'returned'),
          coalesce((v_operation->>'returned_at')::timestamptz, now()), v_local_id)
        returning id into v_remote_id;
      else
        insert into public.payments(session_id, shop_id, amount, payment_type, notes, paid_at, local_id)
        values (p_session_id, p_shop_id, (v_operation->>'amount')::numeric,
          v_operation->>'payment_type', v_operation->>'notes',
          coalesce((v_operation->>'paid_at')::timestamptz, now()), v_local_id)
        returning id into v_remote_id;
      end if;
    else
      v_remote_id := nullif(v_operation->>'remote_id', '')::uuid;
      if v_remote_id is null then raise exception 'Financial edit is missing its remote row id'; end if;
      if v_table = 'sales' then
        update public.sales as sale_row set
          product_id = (v_operation->>'product_id')::uuid,
          quantity = (v_operation->>'quantity')::integer,
          unit_price = (v_operation->>'unit_price')::numeric,
          total_amount = coalesce((v_operation->>'total_amount')::numeric,
            (v_operation->>'quantity')::numeric * (v_operation->>'unit_price')::numeric),
          sold_at = coalesce((v_operation->>'sold_at')::timestamptz, sale_row.sold_at),
          voided_at = nullif(v_operation->>'voided_at', '')::timestamptz
        where sale_row.id = v_remote_id and sale_row.shop_id = p_shop_id and sale_row.session_id = p_session_id;
      elsif v_table = 'returns' then
        update public.returns as return_row set
          product_id = (v_operation->>'product_id')::uuid,
          quantity = (v_operation->>'quantity')::integer,
          unit_price = (v_operation->>'unit_price')::numeric,
          reason = coalesce(v_operation->>'reason', return_row.reason),
          returned_at = coalesce((v_operation->>'returned_at')::timestamptz, return_row.returned_at),
          voided_at = nullif(v_operation->>'voided_at', '')::timestamptz
        where return_row.id = v_remote_id and return_row.shop_id = p_shop_id and return_row.session_id = p_session_id;
      else
        update public.payments as payment_row set
          amount = (v_operation->>'amount')::numeric,
          payment_type = v_operation->>'payment_type',
          notes = v_operation->>'notes',
          paid_at = coalesce((v_operation->>'paid_at')::timestamptz, payment_row.paid_at),
          voided_at = nullif(v_operation->>'voided_at', '')::timestamptz
        where payment_row.id = v_remote_id and payment_row.shop_id = p_shop_id and payment_row.session_id = p_session_id;
      end if;
      if not found then raise exception 'Financial row was not found in the active driver session'; end if;
    end if;

    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'table_name', v_table, 'local_id', v_local_id,
      'local_db_id', (v_operation->>'local_db_id')::bigint,
      'remote_id', v_remote_id
    ));
  end loop;

  select coalesce(b.outstanding_amount, 0) into v_after
  from private.driver_outstanding_balances() b where b.shop_id = p_shop_id;
  v_after := coalesce(v_after, 0);
  if coalesce(v_credit_limit, 0) > 0
     and v_after > v_credit_limit + 0.009
     and v_after > v_before + 0.009 then
    raise exception using
      errcode = 'P0001',
      message = format('CREDIT_LIMIT_EXCEEDED: shop limit is LKR %s; projected outstanding is LKR %s',
        to_char(v_credit_limit, 'FM999999999990.00'), to_char(v_after, 'FM999999999990.00'));
  end if;

  insert into private.driver_sale_entry_receipts(entry_id, driver_id, shop_id, result)
  values (p_entry_id, v_driver_id, p_shop_id, v_result);
  return v_result;
end;
$$;

revoke all on function public.record_driver_sale_entry(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function public.record_driver_sale_entry(uuid, uuid, uuid, jsonb) to authenticated;

-- Driver financial writes must use the atomic endpoint. Admin correction flows
-- retain their existing privileged path; direct driver calls cannot race the
-- row lock or omit the linked payment decision.
create or replace function private.require_atomic_driver_financial_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'driver'
  ) and coalesce(current_setting('app.atomic_driver_sale_entry', true), '') <> 'on' then
    raise exception 'Driver financial changes must use record_driver_sale_entry';
  end if;
  return new;
end;
$$;

drop trigger if exists require_atomic_driver_sales_write on public.sales;
create trigger require_atomic_driver_sales_write
before insert or update on public.sales
for each row execute function private.require_atomic_driver_financial_write();
drop trigger if exists require_atomic_driver_returns_write on public.returns;
create trigger require_atomic_driver_returns_write
before update on public.returns
for each row execute function private.require_atomic_driver_financial_write();
drop trigger if exists require_atomic_driver_payments_write on public.payments;
create trigger require_atomic_driver_payments_write
before update on public.payments
for each row execute function private.require_atomic_driver_financial_write();
