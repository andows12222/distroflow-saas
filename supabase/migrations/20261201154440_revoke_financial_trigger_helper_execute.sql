-- This SECURITY DEFINER trigger helper is only called by its table triggers.
-- Callers must not be able to invoke the helper directly.
revoke all on function private.require_atomic_driver_financial_write()
  from public, anon, authenticated;
