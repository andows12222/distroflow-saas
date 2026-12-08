-- Record cash verification through an authoritative, driver-scoped RPC.
-- The RPC locks the session and derives expected cash from active payments and expenses.
create or replace function private.record_driver_cash_variance(
  p_session_id uuid,
  p_reported_cash numeric,
  p_explanation text
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_session public.route_sessions%rowtype;
  v_expected numeric;
  v_variance numeric;
  v_note text;
begin
  select * into v_session
  from public.route_sessions
  where id = p_session_id
  for update;

  if not found then
    raise exception 'Route session not found';
  end if;
  if v_session.driver_id is distinct from (select auth.uid()) then
    raise exception 'Session access denied';
  end if;
  if nullif(trim(p_explanation), '') is null then
    raise exception 'Variance explanation is required';
  end if;

  select
    coalesce((select sum(p.amount) from public.payments p
      where p.session_id = p_session_id and p.voided_at is null), 0)
    - coalesce((select sum(e.amount) from public.expenses e
      where e.session_id = p_session_id and e.voided_at is null), 0)
  into v_expected;

  v_variance := coalesce(p_reported_cash, 0) - v_expected;
  v_note := 'CASH_VARIANCE: Expected LKR ' || to_char(v_expected, 'FM999999990.00') ||
    ', Reported LKR ' || to_char(coalesce(p_reported_cash, 0), 'FM999999990.00') ||
    ', Variance LKR ' || to_char(v_variance, 'FM999999990.00') ||
    '. Reason: ' || trim(p_explanation);

  update public.route_sessions
  set notes = v_note
  where id = p_session_id;

  return jsonb_build_object(
    'session_id', p_session_id,
    'expected_cash', v_expected,
    'reported_cash', coalesce(p_reported_cash, 0),
    'variance', v_variance,
    'notes', v_note
  );
end;
$$;

grant execute on function private.record_driver_cash_variance(uuid, numeric, text) to authenticated;

create or replace function public.record_driver_cash_variance(
  p_session_id uuid,
  p_reported_cash numeric,
  p_explanation text
)
returns jsonb
language sql
security invoker
set search_path=''
as $$
  select private.record_driver_cash_variance(p_session_id, p_reported_cash, p_explanation);
$$;

revoke all on function public.record_driver_cash_variance(uuid, numeric, text) from public;
grant execute on function public.record_driver_cash_variance(uuid, numeric, text) to authenticated;
