-- ============================================================
-- Add credit_limit column to shops if not already present
-- ============================================================
ALTER TABLE shops ADD COLUMN IF NOT EXISTS credit_limit numeric NOT NULL DEFAULT 0;

-- ============================================================
-- Function: enforce_credit_limit_on_payment()
-- Runs BEFORE INSERT on payments table.
-- Blocks any payment record that would cause a shop's
-- outstanding balance to exceed its credit limit.
-- ============================================================
CREATE OR REPLACE FUNCTION enforce_credit_limit_on_payment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_credit_limit numeric;
  v_current_balance numeric;
  v_new_debt numeric;
  v_projected_balance numeric;
BEGIN
  -- Only enforce for payments that create or increase debt
  -- (outstanding or partial payment types)
  IF NEW.payment_type NOT IN ('outstanding', 'partial') THEN
    RETURN NEW;
  END IF;

  -- Get the shop's credit limit
  SELECT COALESCE(credit_limit, 0) INTO v_credit_limit
  FROM shops
  WHERE id = NEW.shop_id;

  -- If no credit limit is set (0 or NULL), skip enforcement
  IF v_credit_limit <= 0 THEN
    RETURN NEW;
  END IF;

  -- Calculate current outstanding balance from the database
  -- by summing all sales, payments, and returns for this shop
  WITH sales_total AS (
    SELECT COALESCE(SUM(COALESCE(total_amount, quantity * unit_price)), 0) AS total
    FROM sales
    WHERE shop_id = NEW.shop_id
  ),
  payments_total AS (
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM payments
    WHERE shop_id = NEW.shop_id
  ),
  returns_total AS (
    SELECT COALESCE(SUM(quantity * unit_price), 0) AS total
    FROM returns
    WHERE shop_id = NEW.shop_id
  )
  SELECT
    GREATEST(sales_total.total - payments_total.total - returns_total.total, 0)
    INTO v_current_balance
  FROM sales_total, payments_total, returns_total;

  -- Calculate the new debt this payment would add
  v_new_debt := GREATEST(NEW.amount, 0);

  -- Projected balance after this transaction
  v_projected_balance := v_current_balance + v_new_debt;

  -- Block if projected balance exceeds credit limit
  IF v_projected_balance > v_credit_limit THEN
    RAISE EXCEPTION 'CREDIT_LIMIT_EXCEEDED: Shop credit limit is LKR %. Current balance is LKR %. This transaction would bring it to LKR %, exceeding the limit by LKR %.',
      v_credit_limit,
      v_current_balance,
      v_projected_balance,
      v_projected_balance - v_credit_limit;
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================
-- Attach the trigger to the payments table
-- ============================================================
DROP TRIGGER IF EXISTS trg_enforce_credit_limit ON payments;
CREATE TRIGGER trg_enforce_credit_limit
  BEFORE INSERT ON payments
  FOR EACH ROW
  EXECUTE FUNCTION enforce_credit_limit_on_payment();