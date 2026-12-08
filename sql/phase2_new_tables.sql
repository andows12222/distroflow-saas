-- ============================================================
-- Phase 2: New Tables for Route Optimization & Lead Onboarding
-- ============================================================

-- 1. Route overrides for ad-hoc day-specific reordering
CREATE TABLE IF NOT EXISTS route_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_date text NOT NULL,
  shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  override_order int NOT NULL DEFAULT 0,
  driver_id uuid,
  created_at timestamp with time zone DEFAULT now(),
  UNIQUE(session_date, shop_id)
);

CREATE INDEX IF NOT EXISTS idx_route_overrides_date ON route_overrides(session_date);

-- 2. Shop leads from driver onboarding
CREATE TABLE IF NOT EXISTS shop_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  phone text,
  address text,
  driver_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at timestamp with time zone DEFAULT now(),
  reviewed_at timestamp with time zone,
  reviewed_by uuid
);

CREATE INDEX IF NOT EXISTS idx_shop_leads_status ON shop_leads(status);

-- 3. Flagged outstanding for shops with 30+ day overdue
CREATE TABLE IF NOT EXISTS flagged_outstanding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  flagged_at timestamp with time zone DEFAULT now(),
  reason text NOT NULL DEFAULT '30+ days outstanding',
  resolved_at timestamp with time zone,
  resolved_by uuid
);

CREATE INDEX IF NOT EXISTS idx_flagged_outstanding_shop ON flagged_outstanding(shop_id);

-- 4. Daily analytics table for trend data (used by forecasting)
CREATE TABLE IF NOT EXISTS daily_analytics (
  day text PRIMARY KEY,
  revenue numeric NOT NULL DEFAULT 0,
  collected numeric NOT NULL DEFAULT 0,
  expenses numeric NOT NULL DEFAULT 0,
  returns_total numeric NOT NULL DEFAULT 0,
  outstanding_created numeric NOT NULL DEFAULT 0,
  shops_served int NOT NULL DEFAULT 0,
  units_sold int NOT NULL DEFAULT 0,
  created_at timestamp with time zone DEFAULT now()
);

-- 5. Add notes column to shops in schema if not exists (already exists in Supabase but ensure)
ALTER TABLE shops ADD COLUMN IF NOT EXISTS notes text;

-- 6. Add email column to shops if not exists
ALTER TABLE shops ADD COLUMN IF NOT EXISTS email text;

-- 7. Add credit_limit column to shops if not exists  
ALTER TABLE shops ADD COLUMN IF NOT EXISTS credit_limit numeric DEFAULT 0;