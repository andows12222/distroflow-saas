-- Keep idempotent settlements subject to the same authoritative balance
-- validation as the legacy settlement wrapper. This prevents a stale admin
-- screen or a replayed request from creating an over-settlement.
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
  v_shop public.shops%rowtype;
  v_outstanding numeric;
  v_id uuid;
begin
  if nullif(trim(p_idempotency_key), '') is null then
    raise exception 'Idempotency key is required';
  end if;
  if not coalesce((select private.is_admin()), false) then
    raise exception 'Admin access required';
  end if;

  select id into v_id
    from public.outstanding_settlements
   where idempotency_key = trim(p_idempotency_key);
  if v_id is not null then return v_id; end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Settlement amount must be greater than zero';
  end if;

  select * into v_shop
    from public.shops
   where id = p_shop_id and is_active = true
   for update;
  if not found then raise exception 'Active shop not found'; end if;

  select greatest(
    0::numeric,
    coalesce((select sum(total_amount) from public.sales where shop_id = p_shop_id and voided_at is null), 0)
      - coalesce((select sum(total_loss) from public.returns where shop_id = p_shop_id and voided_at is null), 0)
      - coalesce((select sum(amount) from public.payments where shop_id = p_shop_id and voided_at is null), 0)
      - coalesce((select sum(settled_amount) from public.outstanding_settlements where shop_id = p_shop_id), 0)
  ) into v_outstanding;

  if p_amount > v_outstanding then
    raise exception 'Settlement exceeds current outstanding balance (%).', v_outstanding;
  end if;

  begin
    insert into public.outstanding_settlements(
      shop_id, settled_amount, settled_by, notes, settled_at, idempotency_key
    ) values (
      p_shop_id, p_amount, coalesce((select auth.uid())::text, 'admin'),
      nullif(trim(p_note), ''), now(), trim(p_idempotency_key)
    ) returning id into v_id;
  exception when unique_violation then
    select id into v_id from public.outstanding_settlements
     where idempotency_key = trim(p_idempotency_key);
  end;

  if v_id is null then raise exception 'Unable to record settlement'; end if;
  return v_id;
end;
$$;

create or replace function public.settle_outstanding_idempotent(
  p_shop_id uuid, p_amount numeric, p_note text, p_idempotency_key text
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
