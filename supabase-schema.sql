-- Supabase database schema for Flour Management
-- Run these commands in the Supabase SQL editor.

-- User profiles table for admin/driver metadata.
CREATE TABLE IF NOT EXISTS profiles (
  id uuid PRIMARY KEY,
  role text NOT NULL,
  name text
);

-- Flour products.
CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  size_kg numeric NOT NULL,
  price_per_unit numeric NOT NULL,
  is_active boolean NOT NULL DEFAULT true
);

-- Shops and route metadata.
CREATE TABLE IF NOT EXISTS shops (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  owner_name text,
  phone text,
  address text,
  route_order int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  session_active boolean NOT NULL DEFAULT true
);

-- Daily driver route sessions.
CREATE TABLE IF NOT EXISTS route_sessions (
  id uuid PRIMARY KEY,
  driverId uuid NOT NULL,
  date text NOT NULL,
  status text NOT NULL,
  created_at timestamp with time zone DEFAULT now(),
  updated_at timestamp with time zone DEFAULT now()
);

-- Recorded sales.
CREATE TABLE IF NOT EXISTS sales (
  id uuid PRIMARY KEY,
  session_id uuid,
  shop_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity int NOT NULL,
  unit_price numeric NOT NULL,
  total_amount numeric GENERATED ALWAYS AS (quantity * unit_price) STORED,
  sold_at timestamp with time zone NOT NULL,
  synced boolean NOT NULL DEFAULT true
);

-- Payment records.
CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY,
  session_id uuid,
  shop_id uuid NOT NULL,
  amount numeric NOT NULL,
  payment_type text NOT NULL,
  notes text,
  paid_at timestamp with time zone NOT NULL,
  synced boolean NOT NULL DEFAULT true
);

-- Returns/damages.
CREATE TABLE IF NOT EXISTS returns (
  id uuid PRIMARY KEY,
  session_id uuid,
  shop_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity int NOT NULL,
  reason text NOT NULL,
  unit_price numeric NOT NULL,
  returned_at timestamp with time zone NOT NULL,
  synced boolean NOT NULL DEFAULT true
);

-- Driver expenses.
CREATE TABLE IF NOT EXISTS expenses (
  id uuid PRIMARY KEY,
  session_id uuid,
  category text NOT NULL,
  amount numeric NOT NULL,
  description text,
  spent_at timestamp with time zone NOT NULL,
  synced boolean NOT NULL DEFAULT true
);

-- Outstanding settlement records.
CREATE TABLE IF NOT EXISTS outstanding_settlements (
  id uuid PRIMARY KEY,
  shop_id uuid NOT NULL,
  settled_amount numeric NOT NULL,
  settled_by text NOT NULL,
  notes text,
  settled_at timestamp with time zone NOT NULL
);

-- View for outstanding balances and shop summary.
DROP VIEW IF EXISTS outstanding_balances;
CREATE VIEW outstanding_balances AS
WITH sales_summary AS (
  SELECT
    shop_id,
    COALESCE(SUM(total_amount), 0) AS total_sold,
    COUNT(*) AS total_transactions,
    MAX(sold_at) AS last_sale_at
  FROM sales
  GROUP BY shop_id
),
payments_summary AS (
  SELECT
    shop_id,
    COALESCE(SUM(amount), 0) AS total_paid,
    MAX(paid_at) AS last_paid_at
  FROM payments
  GROUP BY shop_id
),
settlements_summary AS (
  SELECT
    shop_id,
    COALESCE(SUM(settled_amount), 0) AS total_settled,
    MAX(settled_at) AS last_settled_at
  FROM outstanding_settlements
  GROUP BY shop_id
)
SELECT
  s.id AS shop_id,
  s.name AS shop_name,
  s.owner_name,
  s.phone,
  s.address,
  s.route_order,
  s.is_active,
  s.session_active,
  COALESCE(ss.total_sold, 0) AS total_sold,
  COALESCE(ps.total_paid, 0) AS total_paid,
  COALESCE(sett.total_settled, 0) AS total_settled,
  GREATEST(COALESCE(ss.total_sold, 0) - COALESCE(ps.total_paid, 0), 0) AS outstanding_amount,
  COALESCE(ss.total_transactions, 0) AS total_transactions,
  ss.last_sale_at,
  ps.last_paid_at,
  sett.last_settled_at
FROM shops s
LEFT JOIN sales_summary ss ON ss.shop_id = s.id
LEFT JOIN payments_summary ps ON ps.shop_id = s.id
LEFT JOIN settlements_summary sett ON sett.shop_id = s.id;
