-- Enforce the shop cap on the audited admin missed-sale correction RPC too.
create or replace function private.shop_fifo_outstanding(p_shop_id uuid)
returns numeric
language sql
security definer
set search_path = ''
as $$
  with events as (
    select s.sold_at as event_at, s.id::text as event_key,
           coalesce(s.total_amount, s.quantity * s.unit_price)::numeric as amount,
           'sale'::text as event_type
    from public.sales s where s.shop_id = p_shop_id and s.voided_at is null
    union all
    select r.returned_at, r.id::text,
           -coalesce(r.total_loss, r.quantity * r.unit_price)::numeric, 'return'::text
    from public.returns r where r.shop_id = p_shop_id and r.voided_at is null
    union all
    select p.paid_at, p.id::text, -p.amount::numeric, 'payment'::text
    from public.payments p where p.shop_id = p_shop_id and p.voided_at is null
    union all
    select st.settled_at, st.id::text, -st.settled_amount::numeric, 'settlement'::text
    from public.outstanding_settlements st where st.shop_id = p_shop_id
  ), running as (
    select e.amount,
           sum(e.amount) over (
             order by e.event_at, e.event_type, e.event_key
             rows between unbounded preceding and current row
           ) as cumulative_amount
    from events e
  )
  select greatest(0::numeric,
    coalesce(sum(r.amount), 0) - least(0::numeric, coalesce(min(r.cumulative_amount), 0)))
  from running r;
$$;

revoke all on function private.shop_fifo_outstanding(uuid) from public, anon, authenticated;

create or replace function private.admin_add_sale_correction(
  p_shop_id uuid,
  p_product_id uuid,
  p_quantity integer,
  p_sold_at timestamptz,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_price numeric;
  v_session_id uuid;
  v_credit_limit numeric;
  v_before numeric;
  v_after numeric;
begin
  if not coalesce((select private.is_admin()), false) then
    raise exception 'Admin access required';
  end if;
  if nullif(trim(p_reason), '') is null then raise exception 'Correction reason is required'; end if;
  if p_quantity <= 0 then raise exception 'Quantity must be greater than zero'; end if;
  if p_sold_at is null then raise exception 'Sale date is required'; end if;

  select s.credit_limit into v_credit_limit
  from public.shops s where s.id = p_shop_id for update;
  if not found then raise exception 'Shop not found'; end if;

  select p.price_per_unit into v_price
  from public.products p where p.id = p_product_id and p.is_active = true;
  if v_price is null then raise exception 'Active product not found'; end if;

  select rs.id into v_session_id
  from public.route_sessions rs
  where rs.session_date = (p_sold_at at time zone 'Asia/Colombo')::date
  order by case when rs.status = 'active' then 0 else 1 end, rs.created_at desc
  limit 1;
  if v_session_id is null then raise exception 'No route session exists for the correction business date'; end if;

  v_before := private.shop_fifo_outstanding(p_shop_id);
  perform set_config('app.atomic_driver_sale_entry', 'on', true);
  insert into public.sales(session_id, shop_id, product_id, quantity, unit_price, total_amount, sold_at, synced)
  values (v_session_id, p_shop_id, p_product_id, p_quantity, v_price, p_quantity * v_price, p_sold_at, true)
  returning id into v_id;

  v_after := private.shop_fifo_outstanding(p_shop_id);
  if coalesce(v_credit_limit, 0) > 0
     and v_after > v_credit_limit + 0.009
     and v_after > coalesce(v_before, 0) + 0.009 then
    raise exception using
      errcode = 'P0001',
      message = format('CREDIT_LIMIT_EXCEEDED: shop limit is LKR %s; projected outstanding is LKR %s',
        to_char(v_credit_limit, 'FM999999999990.00'), to_char(v_after, 'FM999999999990.00'));
  end if;

  insert into public.corrections(table_name, record_id, action, new_values, corrected_by, reason)
  select 'sales', s.id, 'add', to_jsonb(s), coalesce((select auth.uid())::text, 'admin'), trim(p_reason)
  from public.sales s where s.id = v_id;
  return v_id;
end;
$$;

revoke all on function private.admin_add_sale_correction(uuid, uuid, integer, timestamptz, text) from public, anon;
grant execute on function private.admin_add_sale_correction(uuid, uuid, integer, timestamptz, text) to authenticated;
