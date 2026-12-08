# Financial, Inventory, and Reconciliation Audit

## Scope and source of truth

The deployed admin and driver applications use Supabase directly. `backend/src` is a separate legacy SQLite API: its column names (`shopId`, `kgSold`, `totalPrice`, `date`) do not match the Supabase schema used by either frontend. It must not be used for production financial writes until it is retired or explicitly migrated.

## Root causes found

1. Admin settlement was a two-request write. The UI inserted `outstanding_settlements`, then inserted `payments`, ignored both response errors, and could leave an audit row without a financial effect. The database also requires every payment to have a route session, so the second insert failed with `A financial record must belong to a route session`.
2. The settlement RPC had the same structural defect: it tried to create a session-bound payment for a cross-session administrative settlement. It now records one atomic settlement ledger event and the balance view subtracts it exactly once.
3. Retrying a settlement could duplicate it. The new idempotent RPC uses a unique idempotency key and returns the already-created settlement on replay.
4. `products.category_id` had two foreign keys to `product_categories`. PostgREST therefore could not infer the requested relationship and returned `PGRST201`. The duplicate FK was removed; the named FK remains.
5. The admin dashboard queried the retired `session_control` relation and used UTC date formatting. It now reads `route_sessions` and uses the Colombo business date.
6. An “outstanding” sale queued a zero-value payment. The database correctly rejects non-positive payments, so those offline queue items could never sync. Debt is now represented by the unpaid sale amount; no zero payment is written.
7. Outstanding totals were independently recomputed in admin, driver, offline helpers, and SQL, with different treatment of returns, voids, and settlements. Admin now consumes `outstanding_balances`; driver online balances include administrative settlements; SQL excludes voided financial records and uses one formula.
8. Several financial tables already have useful protections: positive amount/quantity checks, immutable financial records, route-session foreign keys, per-session `local_id` uniqueness, stock guards, and session-state guards. The offline client currently still sends separate queue events for sale, return, and payment, so a multi-line sale can be partially visible while syncing.

## Authoritative formula

`max(0, non_voided_sales - non_voided_returns - non_voided_payments - administrative_settlements)`

All amounts remain numeric in the database. Presentation code converts values to numbers and formats currency; it must not be the authority for balances or credit enforcement.

## Target data flow

### Sale/payment, online or offline

```text
Driver UI
  | validate UX only; create operation/local id
  v
Dexie local transaction + durable outbox
  | offline: wait; online: replay in order
  v
Supabase atomic financial RPC / guarded insert
  | session, driver, stock, credit, amount, idempotency validation
  v
Sales/payments/returns ledger + stock/session constraints
  |
  +--> canonical balance/report views
  +--> outbox acknowledgement by (table, session_id, local_id)
```

### Session/day-end reconciliation

```text
route_session + truck_loads
  + non-voided sales / returns / payments / expenses
  v
server-side reconciliation query
  + expected cash = session payments - session expenses
  + stock remaining = loaded - sold - returned
  + outstanding = canonical shop ledger balance
  v
close-session RPC locks session, validates stock/cash policy, then closes
```

## Changes made

- Added `supabase/migrations/20261128120000_authoritative_outstanding_and_settlement.sql`.
- Removed the duplicate product-category FK.
- Rebuilt `outstanding_balances` to include non-voided returns, payments, and settlements.
- Reworked admin settlement to be atomic and added `settle_outstanding_idempotent`.
- Refactored admin outstanding UI to use the canonical view and RPC.
- Fixed dashboard relation/date queries.
- Removed invalid zero-payment creation for outstanding sales.
- Included settlements in the driver's online outstanding calculation.
- Removed obsolete axios/MUI dependencies from legacy login/API compatibility files so all three workspaces type-check.

## Verification

- Admin TypeScript check: passed.
- Driver TypeScript check: passed.
- Backend TypeScript build: passed.
- Admin production build: passed.
- Driver production build/PWA generation: passed.
- Live database check: canonical outstanding view matched an independent recomputation for every active shop (`0` mismatches).
- Live database check: only the named product-category FK remains.
- Live database check: both settlement RPCs are executable by authenticated users and retain the private admin-role check.

## Remaining production risks

- Sale entry still emits several independent outbox events. A future `record_sale_transaction` RPC should accept the complete sale, returns, and payment allocation as one idempotent command and commit them together.
- Driver offline balances do not have a local administrative-settlement table, so an offline driver can only see the last synchronized settlement state.
- The legacy SQLite backend remains divergent and should be removed from deployment or migrated behind the same Supabase contract.
- Reports should be moved to server-side date-range RPCs so every report uses `Asia/Colombo` boundaries and identical void/session rules.
- Before production rollout, test concurrent settlement clicks, replay the same outbox item, partial payment, return after payment, voided sale/payment, stock overrun, and closing a session with a stock discrepancy.
