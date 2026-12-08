# Driver Financial and Inventory Audit

## Observed architecture

The driver UI writes optimistic records to Dexie and separately appends `sales`, `returns`, `payments`, and `expenses` commands to `syncQueue`. When online, `syncEngine.ts` converts local IDs to remote UUIDs and inserts each command into Supabase. Supabase is the authority: RLS restricts financial rows to the driver's route sessions, route-session triggers require a session, stock is guarded by `guard_sale_stock()`, and `(session_id, local_id)` prevents duplicate replay.

The local `backend/src/routes/driver.ts` is a legacy SQLite API with a different schema (`shopId`, `kgSold`, `totalPrice`, `date`). The current driver app does not call it; it cannot be treated as a shared financial implementation without a contract migration.

## Bugs and inconsistencies found

### Sales, pricing, and stock

- `SaleEntry` computes totals in JavaScript from `price_per_unit * quantity`; there is no discount/tax model and no integer-money/rounding policy. The database only validates the line total as quantity times unit price.
- The “full” payment mode can be selected with an amount below the net bill, but `debtCreated` treats all full-mode payments as zero debt. This can understate outstanding balances.
- A sale with multiple products is emitted as multiple independent queue rows. A reconnect can commit some lines and leave the rest pending.
- Edit mode deletes local sale/payment/return rows but does not queue server-side voids or compensating events. Existing cloud rows therefore remain and the replacement entry can double count.
- Client stock checks are useful UX only. The server stock trigger is authoritative. The current client counts `returned` quantities as consumed stock, which is correct only if “returned” means unusable/removed inventory; it is not correct for resalable customer returns.
- The UI uses product price at entry time, but there is no immutable price snapshot/version contract beyond the line `unit_price`.

### Outstanding and payment collection

- `calcOutstanding`, `SaleEntry`, `DriverOutstandingPage`, and `SettlementModal` each calculate balances independently.
- Local outstanding calculations do not exclude voided records and do not include administrative settlements.
- Driver online outstanding calculations use raw sales/payments/returns rather than the same server-derived balance source as admin.
- Credit-limit enforcement in `syncEngine.ts` fetches sales, payments, and returns separately and projects a balance in the client. Concurrent devices can pass this check simultaneously; it is not authoritative.
- The driver records cash collection as a payment, but there is no payment-method field for cash/cheque/digital beyond the broad `payment_type` values. Session cash reconciliation therefore cannot reliably separate tender types.
- Goods returns display a credit-note message but only insert return rows. The effect is correct only if returns are intended to reduce customer debt; no explicit credit-note/return allocation exists.

### Offline queue and reconciliation

- The queue is serialized in one browser tab, but commands are separate and there is no transaction/group ID tying a sale, its returns, and its payment together.
- Financial insert idempotency is good at the row level through `local_id`, but queue creation and the local record insert are two separate Dexie operations. A crash between them can leave an orphaned local record or orphaned queue row.
- Retry failures remain queued indefinitely except for a client-only credit-limit cleanup path. Permanent business errors such as invalid stock, closed session, or malformed data need an explicit rejected state and user-visible resolution.
- `resolveFinancialSessionId` preserves a stored session identity, which is safe, but it cannot repair records that were created without a durable remote session identity.
- Master-data refresh downloads today’s truck loads but does not download administrative settlement events into Dexie. Offline balances can therefore be stale after an admin settlement.
- `downloadMasterData` does not report every individual query error, so a partial master-data refresh can look successful.

### Session and day-end reconciliation

- Day summary computes `payments - expenses` locally and stores variance as a string in `route_sessions.notes`. It does not persist actual cash, variance amount, stock counts, or a reconciliation status as structured data.
- Day summary is based on local Dexie rows and can be stale while outbox items are pending.
- The displayed date uses the device locale in places while business-session selection uses Colombo time. This can produce a different displayed day around UTC boundaries.
- Session close validation exists in the database for stock discrepancies, but the driver UI does not present a complete server reconciliation result before close.

## Target flow

```text
Driver command (one operation_id)
  -> local Dexie transaction: command + outbox + optimistic projection
  -> online replay in FIFO order
  -> server RPC validates auth/session/stock/credit and locks shop/session
  -> one atomic ledger commit
  -> idempotent response (same operation_id returns same result)
  -> local rows marked confirmed; rejected commands remain inspectable
  -> refresh server projection and reconciliation summary
```

```text
Session close request
  -> server locks route session
  -> derive non-voided sales, payments by tender, expenses, returns
  -> derive stock = loaded - sold - returned/discarded by policy
  -> compare actual cash and stock counts
  -> reject with structured discrepancies, or commit reconciliation + close
```

## Implementation order

1. Fix deterministic client math, invalid full-payment behavior, local edit handling, and Colombo display dates.
2. Add structured outbox status/group metadata and user-visible permanent rejection handling.
3. Add an atomic server command for a complete sale/payment/return group with idempotency.
4. Add structured session reconciliation storage/RPC and make both admin and driver consume it.
5. Retire or migrate the legacy SQLite backend.

## Manual verification matrix

- Offline multi-product sale, reconnect halfway through, reload app, verify exactly one server result per line.
- Edit an already-synced sale and verify old rows are voided rather than duplicated.
- Full, partial, credit, cheque, and cash collection; verify tender totals and outstanding.
- Two rapid collection taps and a retry after a timeout; verify one ledger event.
- Return resalable goods and spoiled goods; verify the agreed stock policy separately.
- Attempt to exceed truck load and credit limit from two devices.
- Close a session with pending outbox, cash variance, and stock discrepancy.
- Cross midnight in Asia/Colombo and verify session date, report date, and local display.

## Implemented in this pass

- Added protected driver balance and session-reconciliation RPCs. The driver now receives the same server-derived balance as admin without direct access to the admin-only settlements table.
- Online day summary now prefers server-derived session totals; offline summary remains a local projection until the outbox is acknowledged.
- Cash variance submission now uses a driver-scoped, session-locking RPC online and a dedicated outbox command offline; it no longer attempts a direct `route_sessions` update that RLS rejects.
- Centralized local outstanding, net-deposit, return, and stock arithmetic in `logic/financialMath.ts` and added executable edge-case tests.
- Rejected underpaid “full” payments and overpayments before queueing.
- Prevented edits to already-synced sales from silently duplicating remote records; unsynced edits remove their pending outbox entries before replacement.
- Fixed the Full Cash default-mode mismatch by deriving payment state from the selected mode; the Confirm Entry preview, Dexie payment row, and remote payment insert now all use the same effective amount.
- Moved partial overpayment validation before optimistic writes, rejected local deletion of already-synced records, deduplicated repeated outbox insertion by local operation ID, and serialized dashboard/master-data loads to prevent overlapping refreshes.

The cash variance note remains a compatibility field because the current schema has no structured reported-cash/reconciliation table. The server RPC makes the write atomic and authoritative, but a future migration should store structured reconciliation records and tender-specific cash totals.

## Verification performed

- `npm run test:financial` passes.
- `frontend-driver` production TypeScript/Vite/PWA build passes.
- `backend` TypeScript build passes.
- Live Supabase check: zero duplicate non-null `(session_id, local_id)` keys. Twelve older financial rows still have `local_id IS NULL`; they predate the current outbox contract and should be reviewed before any historical deduplication or migration.
- Live security advisor still reports only pre-existing legacy warnings for exposed security-definer functions and disabled leaked-password protection; the new driver RPCs are not among the findings.
