import db, {
  Product,
  Shop,
  Sale,
  Payment,
  Return,
  Expense,
  TruckLoad,
} from "../db/localDb";
import { supabase } from "../db/supabase";
import { useAuthStore } from "../store/useStore";
import { getColomboBusinessDate } from "../utils/businessDate";

const REMOTE_TABLE_MAP: Record<string, string> = {
  sales: "sales",
  payments: "payments",
  returns: "returns",
  expenses: "expenses",
  sessions: "route_sessions",
  shops: "shops",
  products: "products",
  truckLoads: "truck_loads",
};

function getRemoteTableName(localTable: string) {
  return REMOTE_TABLE_MAP[localTable] || localTable;
}

function normalizeKey(value: any) {
  return String(value ?? "").trim().toLowerCase();
}

function serializeSyncError(error: any) {
  if (!error) return "Unknown sync error";
  return JSON.stringify({
    message: error.message,
    code: error.code,
    details: error.details,
    hint: error.hint,
    status: error.status,
  }, (_key, value) => value === undefined ? undefined : value) || String(error);
}

export function shopSignature(shop: { name?: string; owner_name?: string; address?: string; route_order?: number }) {
  return [
    normalizeKey(shop.name),
    normalizeKey(shop.owner_name),
    normalizeKey(shop.address),
    String(shop.route_order ?? ""),
  ].join("|");
}

export function productSignature(product: { name?: string; size_kg?: number; price_per_unit?: number }) {
  return [
    normalizeKey(product.name),
    String(product.size_kg ?? ""),
    String(product.price_per_unit ?? ""),
  ].join("|");
}

const LAST_SYNC_AT_KEY = "flour_last_sync_at";
let syncInProgress = false;
let activeSyncPromise: Promise<void> | null = null;
let syncRequestedWhileRunning = false;
const FINANCIAL_TABLES = new Set(["sales", "payments", "returns", "expenses"]);

export function getLastSyncAt() {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(LAST_SYNC_AT_KEY);
}

function recordSyncSuccess() {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(LAST_SYNC_AT_KEY, new Date().toISOString());
}

export function toSnake(s: string) {
  return s.replace(/([A-Z])/g, (m) => `_${m.toLowerCase()}`);
}

export function convertToSnake(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(convertToSnake);
  if (typeof obj === "object") {
    const out: any = {};
    for (const [k, v] of Object.entries(obj)) {
      const key = toSnake(k);
      out[key] = convertToSnake(v);
    }
    return out;
  }
  return obj;
}

// ---------------------------------------------------------------------------
// Financial session resolution (Bug 1)
//
// While offline, a queued financial insert can carry a stale / missing
// remoteSessionId (the local session's remoteId may not have been synced or
// may point at a previous business day). Posting against such a session causes
// the cloud trigger guard_sale_stock() to raise "No truck load exists for this
// session and product" (P0001)and the insert stays in the queue forever, which
// leaves the sale/payment out of the cloud financial recordsires-> the driver sees
// full outstanding despite having taken full payment.
//
// Before inserting a financial record we re-resolve its session_id, while
// online, to a real, driver-owned, ACTIVE route session for the record's own
// business date. Stale payloads therefore self-heal on the next online retry
// without weakening guard_sale_stock() (we simply point the insert at the correct
// session that actually holds the truck load). Items that cannot be resolved yet
// (e.g. still offline) keep their original payload and retried later.
// ---------------------------------------------------------------------------
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

import { getBusinessDate } from "../utils/businessDate";

function formatColomboDate(iso: string): string | null {
  if (!iso) return null;
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return null;
    return getBusinessDate(dt);
  } catch {
    return null;
  }
}

export async function resolveFinancialSessionId(
  payloadSnake: any,
  tableName: string,
  localDbId?: number
): Promise<void> {
  if (typeof window !== "undefined" && !navigator.onLine) return;

  const eventTs =
    tableName === "sales"
      ? payloadSnake.sold_at
      : tableName === "payments"
        ? payloadSnake.paid_at
        : tableName === "returns"
          ? payloadSnake.returned_at
          : payloadSnake.spent_at;

  const recordDate = formatColomboDate(eventTs);

  let authUserId: string | null = null;
  try {
    const authState = useAuthStore && (useAuthStore as any).getState ? (useAuthStore as any).getState() : null;
    const currentUserId = authState?.session?.user?.id;
    authUserId =
      typeof currentUserId === "string" &&
      UUID_PATTERN.test(currentUserId)
        ? currentUserId
        : null;
  } catch {
    authUserId = null;
  }
  // Deterministic session recovery only. A queued item session_id is
  // NEVER silently reassigned unless it can be uniquely re-established from the
  // authenticated driver identity + the record business date + an existing
  // stored session identity (the queued id AND/OR the remoteId stored on the
  // local Dexie session for the underlying financial record).

  const storedSessionIds = new Set<string>();

  const queuedSessionId = payloadSnake.session_id;
  if (typeof queuedSessionId === "string" && UUID_PATTERN.test(queuedSessionId)) {
    storedSessionIds.add(queuedSessionId);
  }

  if (localDbId != null && Number.isInteger(localDbId)) {
    const localTable = (db as any)[tableName];
    if (localTable && typeof localTable.get === "function") {
      const rec = await localTable.get(Number(localDbId));
      if (rec && typeof rec.sessionId === "number") {
        const localSession = await (db as any).sessions?.get(Number(rec.sessionId));
        if (localSession && typeof localSession.remoteId === "string" && UUID_PATTERN.test(localSession.remoteId)) {
          storedSessionIds.add(localSession.remoteId);
        }
      }
    }
  }

  if (storedSessionIds.size === 0 || !recordDate || !authUserId) {
    console.warn(
      "Sync: cannot deterministically resolve financial " + tableName +
      " session (need unique driver + business date + stored session identity);" +
      " keeping queued without reassigning."
    );
    return;
  }

  let candidates: any[] = [];
  try {
    const { data } = await supabase
      .from("route_sessions")
      .select("id, driver_id, session_date, status")
      .in("id", [...storedSessionIds])
      .eq("driver_id", authUserId)
      .eq("session_date", recordDate);
    candidates = (data as any[]) || [];
  } catch {
    candidates = [];
  }

  if (candidates.length !== 1) {
    console.warn(
      "Sync: financial " + tableName + " session resolution found " +
      candidates.length + " candidate(s); keeping queued, no reassignment."
    );
    return;
  }

  const resolvedId = String(candidates[0].id);
  if (resolvedId !== queuedSessionId) {
    console.info(
      "Sync: deterministically re-resolved financial " + tableName +
      " session_id to " + resolvedId + "."
    );
  }
  payloadSnake.session_id = resolvedId;
}

// Add an operation to the sync queue
export async function queueOperation(
  tableName: string,
  operation: "insert" | "update" | "delete",
  payload: any,
  deferSync = false
) {
  const localId = payload?.localId;
  if (localId != null) {
    const existing = await db.syncQueue
      .filter((item) =>
        item.tableName === tableName &&
        item.operation === operation &&
        String(item.payload?.localId ?? "") === String(localId)
      )
      .first();
    if (existing) {
      await db.syncQueue.update(existing.id!, {
        payload,
        createdAt: new Date().toISOString(),
      });
      return;
    }
  }

  await db.syncQueue.add({
    tableName,
    operation,
    payload,
    createdAt: new Date().toISOString(),
    attempts: 0,
  });

  if (!deferSync && typeof navigator !== "undefined" && navigator.onLine) {
    if (activeSyncPromise) syncRequestedWhileRunning = true;
    processSyncQueue().catch((err) =>
      console.error("Auto-sync after queue add failed:", err)
    );
  }
}

// Remove an optimistic operation only when it has not reached the server yet.
// Synced financial records must be voided through an authoritative correction
// flow; silently deleting them locally would create duplicate cloud history.
export async function removePendingOperation(tableName: string, localId: string) {
  const items = await db.syncQueue.toArray();
  for (const item of items) {
    if (item.tableName === tableName && String(item.payload?.localId ?? "") === String(localId)) {
      await db.syncQueue.delete(item.id!);
    }
  }
}

// Process the sync queue when online
async function runSyncQueue() {
  if (syncInProgress) {
    console.debug("Sync: skipped because another sync run is already in progress");
    return;
  }
  syncInProgress = true;

  try {
    // Process new inserts before edits. A stale UPDATE policy or an old
    // synced-sale edit must not delay a newly recorded debt collection.
    const queue = (await db.syncQueue.toArray()).sort((a, b) => {
      const priority = (item: typeof a) => item.operation === "insert" ? 0 : item.operation === "update" ? 1 : 2;
      return priority(a) - priority(b) ||
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
    if (queue.length === 0) {
      recordSyncSuccess();
      return;
    }

    const handledQueueIds = new Set<number>();
    const entryGroups = new Map<string, typeof queue>();
    for (const queued of queue) {
      const entryId = queued.payload?.entryId;
      if (!entryId || !["sales", "payments", "returns"].includes(queued.tableName)) continue;
      const group = entryGroups.get(String(entryId)) || [];
      group.push(queued);
      entryGroups.set(String(entryId), group);
    }

    for (const [entryId, group] of entryGroups) {
      if (!group.some((queued) => queued.tableName === "sales")) continue;
      const marker = queue.find((queued) =>
        queued.tableName === "sale_entry_commit" && queued.payload?.entryId === entryId
      );
      if (!marker) continue;
      for (const queued of [...group, marker]) if (queued.id != null) handledQueueIds.add(queued.id);
      try {
        const preparedOperations = [];
        let shopRemoteId: string | null = null;
        let sessionRemoteId: string | null = null;
        for (const queued of group) {
          const payload = { ...(queued.payload || {}) };
          const localDbId = Number(payload.localDbId ?? payload.id);
          const localId = String(payload.localId ?? "");
          if (!localId || !Number.isInteger(localDbId)) throw new Error("Sale entry is missing its local operation identity");
          const payloadSnake = convertToSnake(payload);
          await resolveFinancialSessionId(payloadSnake, queued.tableName, localDbId);
          const shopLocalId = Number(payload.shopId ?? payload.shop_id);
          const shop = await db.shops.get(shopLocalId);
          if (!shop?.remoteId) throw new Error("Shop is not synced to the server yet");
          const sessionId = String(payloadSnake.session_id || "");
          if (!UUID_PATTERN.test(sessionId)) throw new Error("Route session is not synced; this sale will retry when online");
          if (shopRemoteId && shopRemoteId !== shop.remoteId) throw new Error("A sale entry cannot contain multiple shops");
          if (sessionRemoteId && sessionRemoteId !== sessionId) throw new Error("A sale entry cannot contain multiple route sessions");
          shopRemoteId = shop.remoteId;
          sessionRemoteId = sessionId;

          const productLocalId = Number(payload.productId ?? payload.product_id);
          if (Number.isFinite(productLocalId)) {
            const product = await db.products.get(productLocalId);
            if (!product?.remoteId) throw new Error("Product is not synced to the server yet");
            payloadSnake.product_id = product.remoteId;
          }
          const operation: Record<string, unknown> = { ...payloadSnake };
          for (const key of ["id", "local_db_id", "local_id", "localId", "localDbId", "remote_id", "remoteId", "synced", "entry_id", "entryId", "rollback_data", "rollbackData"]) delete operation[key];
          operation.table_name = queued.tableName;
          operation.operation = queued.operation;
          if (queued.operation === "update") {
            operation.remote_id = payload.remoteId || payload.remote_id;
          }
          operation.local_id = localId;
          operation.local_db_id = localDbId;
          operation.session_id = sessionId;
          operation.shop_id = shop.remoteId;
          preparedOperations.push(operation);
        }

        const { data, error } = await supabase.rpc("record_driver_sale_entry", {
          p_entry_id: entryId,
          p_shop_id: shopRemoteId,
          p_session_id: sessionRemoteId,
          p_operations: preparedOperations,
        });
        if (error) throw error;
        const results = Array.isArray(data) ? data : [];
        for (const result of results) {
          const table: any = (db as any)[result.table_name];
          if (table && result.local_db_id != null) {
            await table.update(Number(result.local_db_id), { remoteId: result.remote_id, synced: true });
          }
        }
        await db.syncQueue.bulkDelete([...group, marker].map((queued) => queued.id!).filter((id) => id != null));
      } catch (err) {
        const message = String((err as any)?.message || err || "");
        const isPermanent = message.includes("CREDIT_LIMIT_EXCEEDED") ||
          /Insufficient truck stock|No truck load exists|route session is no longer active|Route session is not active|A financial record must belong to a route session/i.test(message);
        if (isPermanent) {
          for (const queued of group) {
            await db.syncQueue.delete(queued.id!);
            const table: any = (db as any)[queued.tableName];
            const localDbId = queued.payload?.localDbId ?? queued.payload?.id;
            if (table && localDbId != null) {
              const record = await table.get(Number(localDbId));
              if (queued.operation === "update" && queued.payload?.rollbackData) {
                await table.update(Number(localDbId), {
                  ...queued.payload.rollbackData,
                  synced: true,
                });
              } else if (record && !record.remoteId) {
                await table.delete(Number(localDbId));
              }
            }
          }
          await db.syncQueue.delete(marker.id!);
        } else {
          for (const queued of [...group, marker]) {
            await db.syncQueue.update(queued.id!, { attempts: queued.attempts + 1 });
          }
        }
        console.error("Atomic driver sale entry sync failed:", entryId, serializeSyncError(err));
      }
    }

    for (const item of queue) {
      if (item.id != null && handledQueueIds.has(item.id)) continue;
      try {
        const remoteTable = getRemoteTableName(item.tableName);
        if (item.tableName === "session_variance") {
          const payload = item.payload || {};
          const { error } = await supabase.rpc("record_driver_cash_variance", {
            p_session_id: payload.session_id,
            p_reported_cash: Number(payload.reported_cash || 0),
            p_explanation: String(payload.explanation || "No difference"),
          });
          if (error) throw error;
          await db.syncQueue.delete(item.id!);
          continue;
        }
        if (!remoteTable) {
          await db.syncQueue.delete(item.id!);
          continue;
        }

        if (item.operation === "update") {
          const payload = { ...item.payload };
          const localDbId = payload.localDbId ?? payload.id;
          let remoteId = payload.remoteId;
          const operationLocalId = payload.localId ?? payload.local_id;
          delete payload.localDbId;
          delete payload.id;
          delete payload.remoteId;
          delete payload.synced;
          delete payload.entryId;
          delete payload.entry_id;
          // local_id is the immutable idempotency key of the original insert.
          delete payload.localId;
          delete payload.local_id;
          delete payload.total_amount;
          delete payload.total_loss;
          delete payload.created_at;
          delete payload.updated_at;
          delete payload.voidedAt;
          if (!remoteId && operationLocalId) {
            const { data: existingRemote, error: lookupError } = await supabase
              .from(remoteTable)
              .select("id")
              .eq("local_id", operationLocalId)
              .maybeSingle();
            if (lookupError) throw lookupError;
            remoteId = existingRemote?.id;
          }
          if (!remoteId) {
            throw new Error(`Missing remote id for ${item.tableName} update`);
          }

          const updatePayload = convertToSnake(payload);
          for (const [key, value] of Object.entries(updatePayload)) {
            if (!key.endsWith("_id") || typeof value !== "number") continue;
            const localTable = key.slice(0, -3) + "s";
            const table: any = (db as any)[localTable];
            const localRecord = table?.get ? await table.get(value) : null;
            if (localRecord?.remoteId) updatePayload[key] = localRecord.remoteId;
          }

          let updatedId: string | null = null;
          if (remoteTable === "route_sessions" && updatePayload.status) {
            const { data: rpcData, error: rpcError } = await supabase.rpc(
              "driver_transition_route_session",
              {
                p_session_id: remoteId,
                p_target_status: updatePayload.status,
              }
            );
            if (rpcError) throw rpcError;
            updatedId = (rpcData as any)?.id ?? remoteId;
          } else {
            const { data, error } = await supabase
              .from(remoteTable)
              .update(updatePayload)
              .eq("id", remoteId)
              .select("id")
              .single();
            if (error) throw error;
            if (!data) throw new Error(`Remote ${item.tableName} update returned no row`);
            updatedId = data.id;
          }

          if (localDbId && updatedId) {
            const localTable: any = (db as any)[item.tableName];
            await localTable.update(Number(localDbId), { remoteId: updatedId, synced: true });
          }
        } else if (item.operation === "insert") {
          const payload = { ...item.payload };
          const localDbId = payload.localDbId ?? payload.id;
          const operationLocalId = payload.localId ? String(payload.localId) : null;
          delete payload.localDbId;
          delete payload.id;
          delete payload.synced;
          // entryId groups the locally queued sale/payment rows so they can be
          // cleaned up together after a server rejection. It is a Dexie-only
          // field; sales and payments do not have an entry_id column in the
          // Supabase schema.
          delete payload.entryId;
          delete payload.entry_id;

          const payloadSnake = convertToSnake(payload);

          const mapLocalForeignKeys = async (obj: any) => {
            if (!obj || typeof obj !== "object") return obj;
            for (const [k, v] of Object.entries(obj)) {
              if (k.endsWith("_id") && (typeof v === "number" || /^[0-9]+$/.test(String(v)))) {
                const base = k.replace(/_id$/, "");
                const localTable = base + "s";
                try {
                  const tbl: any = (db as any)[localTable];
                  if (tbl && typeof tbl.get === "function") {
                    const rec = await tbl.get(Number(v));
                    if (rec && rec.remoteId) {
                      obj[k] = rec.remoteId;
                      console.debug(`Mapped local ${k}=${v} -> remote ${rec.remoteId}`);
                    } else {
                      console.debug(`No remoteId for local ${localTable}[${v}]`);
                    }
                  }
                } catch (e) {
                  console.debug("Failed to map foreign key", k, v, e);
                }
              }
              if (typeof obj[k] === "object") await mapLocalForeignKeys(obj[k]);
            }
          };

          const ensureRemoteForLocalRecord = async (localTable: string, localId: number) => {
            if (FINANCIAL_TABLES.has(localTable)) {
              console.warn(`ensureRemoteForLocalRecord blocked for financial table ${localTable}`);
              return null;
            }
            try {
              const tbl: any = (db as any)[localTable];
              if (!tbl || typeof tbl.get !== "function") return null;
              const rec = await tbl.get(Number(localId));
              if (!rec) return null;
              if (rec.remoteId) return rec.remoteId;

              const { id, remoteId, synced, localId: _localId, ...rest } = rec;
              const payload = convertToSnake(rest);
              const remoteTable = getRemoteTableName(localTable);
              console.debug(`Creating missing remote ${remoteTable} for local id ${localId}`, payload);
              const { data: created, error: createErr } = await supabase
                .from(remoteTable)
                .insert(payload)
                .select()
                .single();

              if (createErr) {
                console.debug(`Failed to create remote ${localTable} for local ${localId}:`, createErr);
                return null;
              }

              await tbl.update(Number(localId), { remoteId: created?.id, synced: true });
              console.debug(`Created remote ${localTable} id=${created?.id} for local ${localId}`);
              return created?.id;
            } catch (e) {
              console.debug("ensureRemoteForLocalRecord error", e);
              return null;
            }
          };

          const safeStringify = (obj: any) => {
            try {
              return JSON.stringify(obj);
            } catch (e) {
              try {
                return JSON.stringify(obj, Object.getOwnPropertyNames(obj));
              } catch (e2) {
                return String(obj);
              }
            }
          };

          await mapLocalForeignKeys(payloadSnake);

          const createMissingRemotesIfAny = async (obj: any) => {
            if (!obj || typeof obj !== "object") return;
            for (const [k, v] of Object.entries(obj)) {
              if (k.endsWith("_id") && (typeof v === "number" || /^[0-9]+$/.test(String(v)))) {
                const base = k.replace(/_id$/, "");
                const localTable = base + "s";
                const created = await ensureRemoteForLocalRecord(localTable, Number(v));
                if (created) {
                  obj[k] = created;
                }
              }
              if (typeof obj[k] === "object") await createMissingRemotesIfAny(obj[k]);
            }
          };

          if (item.tableName === "sessions") {
            if (payloadSnake.date && !payloadSnake.session_date) {
              payloadSnake.session_date = payloadSnake.date;
            }
            delete payloadSnake.date;
            delete payloadSnake.created_at;
            delete payloadSnake.updated_at;
            if (!payloadSnake.driver_id) {
              try {
                const authState = useAuthStore && (useAuthStore as any).getState ? (useAuthStore as any).getState() : null;
                const currentUserId = authState?.session?.user?.id;
                const isUuid = typeof currentUserId === "string" && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(currentUserId);
                if (isUuid) {
                  payloadSnake.driver_id = currentUserId;
                } else {
                  console.debug("No valid driver UUID in auth session; leaving driver_id unset");
                }
              } catch (e) {
                console.debug("Failed to read auth state for driver_id", e);
              }
            }

            if (payloadSnake.session_date) {
              const { data: existingSession, error: existingSessionError } = await supabase
                .from(remoteTable)
                .select("*")
                .eq("session_date", payloadSnake.session_date)
                .eq("driver_id", payloadSnake.driver_id)
                .order("id", { ascending: false })
                .limit(1)
                .maybeSingle();

              if (!existingSessionError && existingSession) {
                if (localDbId) {
                  const localTableObj: any = (db as any)[item.tableName];
                  if (localTableObj && typeof localTableObj.update === "function") {
                    await localTableObj.update(localDbId, {
                      remoteId: existingSession.id,
                      status: existingSession.status ?? payloadSnake.status,
                      synced: true,
                    });
                  }
                }
                console.info("Linked local session queue item", item.id, "to existing remote session", existingSession.id);
                await db.syncQueue.delete(item.id!);
                continue;
              }
            }
          }

          await createMissingRemotesIfAny(payloadSnake);

          // Deterministic financial session recovery (Bug 1): resolves using only
          // driver + business date + stored session identity; never reassigns to an
          // arbitrary session and never silently moves a financial record.
          if (FINANCIAL_TABLES.has(item.tableName) && item.operation === "insert") {
            await resolveFinancialSessionId(payloadSnake, item.tableName, localDbId);
          }

          const GENERATED_COLUMNS: Record<string, string[]> = {
            sales: ["total_amount", "synced"],
            payments: ["synced"],
            returns: ["synced"],
            expenses: ["synced"],
            route_sessions: [],
            shops: [],
            products: [],
          };

          const generatedColsForTable = GENERATED_COLUMNS[remoteTable] || [];
          const insertPayload = { ...payloadSnake };
          if (FINANCIAL_TABLES.has(item.tableName)) {
            if (!operationLocalId) {
              throw new Error(`Missing local operation id for ${item.tableName} insert`);
            }
            insertPayload.local_id = operationLocalId;
          }
          for (const col of generatedColsForTable) {
            delete insertPayload[col];
          }
          if (remoteTable !== "route_sessions") {
            delete insertPayload.created_at;
            delete insertPayload.updated_at;
          }

          console.debug("Sync: inserting to", remoteTable, "queueId:", item.id);
          console.debug("  localTable:", item.tableName);
          console.debug("  payload:", safeStringify(payload));
          console.debug("  payloadSnake:", safeStringify(payloadSnake));
          console.debug("  insertPayload (after filtering):", safeStringify(insertPayload));

          let insertResult: { data: any; error: any };
          if (remoteTable === "expenses") {
            const { data: rpcData, error: rpcError } = await supabase.rpc("record_driver_expense", {
              p_session_id: insertPayload.session_id,
              p_category: insertPayload.category,
              p_amount: insertPayload.amount,
              p_description: insertPayload.description ?? null,
              p_spent_at: insertPayload.spent_at ?? new Date().toISOString(),
              p_local_id: operationLocalId ?? insertPayload.local_id ?? null,
            });
            insertResult = { data: rpcData ? { id: (rpcData as any).id } : null, error: rpcError };
          } else if (FINANCIAL_TABLES.has(item.tableName)) {
            throw new Error(`Direct insert into financial table "${remoteTable}" is disabled; use the dedicated RPC.`);
          } else {
            insertResult = await supabase
              .from(remoteTable)
              .insert(insertPayload)
              .select()
              .single();
          }

          if (insertResult.error) {
            const isDuplicateOperation =
              FINANCIAL_TABLES.has(item.tableName) &&
              operationLocalId &&
              (insertResult.error as any).code === "23505";
            if (isDuplicateOperation) {
              insertResult = await supabase
                .from(remoteTable)
                .select("*")
                .eq("session_id", insertPayload.session_id)
                .eq("local_id", operationLocalId)
                .single();
            }
          }

          if (insertResult.error) {
            console.error("Supabase insert error for queue item:", item.id);
            console.error("  remoteTable:", remoteTable);
            console.error("  payloadSnake:", safeStringify(payloadSnake));
            console.error("  error:", safeStringify({
              message: insertResult.error.message,
              details: (insertResult.error as any).details,
              hint: (insertResult.error as any).hint,
              code: (insertResult.error as any).code || (insertResult.error as any).status,
            }));
            throw insertResult.error;
          }

          const { data } = insertResult;
          console.info("Synced queue item", item.id, "-> remote id", data?.id);

          if (localDbId) {
            const localTableObj: any = (db as any)[item.tableName];
            if (localTableObj && typeof localTableObj.update === "function") {
              await localTableObj.update(localDbId, {
                remoteId: data.id,
                synced: true,
              });
            }
          }
        }

        await db.syncQueue.delete(item.id!);
      } catch (err) {
        const errMsg = String((err as any)?.message || err || "");
        const errCode = String((err as any)?.code || "");

        // These are terminal business rejections, not transient network
        // failures. Keeping them in the outbox causes the Android app to retry
        // forever and keeps invalid optimistic rows in local balances. Remove
        // the rejected offline entry as a unit; rows already accepted by the
        // server are protected by synced/remoteId and remain untouched.
        const isTerminalValidation =
          /Insufficient truck stock|No truck load exists|route session is no longer active|A financial record must belong to a route session/i.test(errMsg);
        if (isTerminalValidation) {
          const entryId = item.payload?.entryId;
          const relatedItems = entryId
            ? (await db.syncQueue.toArray()).filter((queued) => queued.payload?.entryId === entryId)
            : [item];

          for (const rejected of relatedItems) {
            await db.syncQueue.delete(rejected.id!);
            const localId = rejected.payload?.localDbId ?? rejected.payload?.id;
            const localTable: any = (db as any)[rejected.tableName];
            if (localTable && localId != null && typeof localTable.get === "function") {
              const localRecord = await localTable.get(Number(localId));
              if (localRecord && !localRecord.synced && !localRecord.remoteId) {
                await localTable.delete(Number(localId));
              }
            }
          }

          console.error(
            `Sync rejected queue item ${item.id}: ${errMsg}. ` +
            "The invalid local entry was removed; correct the quantity/session and create it again."
          );
          continue;
        }

        // Only permanently remove an operation when we KNOW it was
        // rejected specifically because of the credit limit.
        //
        // Do NOT use PostgreSQL P0001 here. P0001 is a generic
        // user-raised exception and is also used by other business
        // validation errors such as missing truck loads.
        if (errMsg.includes("CREDIT_LIMIT_EXCEEDED")) {
          console.warn(
            "Sync: credit limit violation for queue item",
            item.id,
            "- permanently removing:",
            errMsg
          );

          await db.syncQueue.delete(item.id!);

          // Only remove a local payment when the server explicitly
          // rejected it for CREDIT_LIMIT_EXCEEDED.
          if (item.tableName === "payments") {
            const localPaymentId = item.payload?.localId ?? item.payload?.id;

            if (localPaymentId != null) {
              try {
                const matchingPayments = await db.payments
                  .filter(
                    p =>
                      String(p.localId ?? p.id) ===
                      String(localPaymentId)
                  )
                  .toArray();

                for (const p of matchingPayments) {
                  if (p.id != null) {
                    await db.payments.delete(p.id);
                  }
                }
              } catch {
                // Best effort cleanup only.
              }
            }
          }
        } else {
          await db.syncQueue.update(item.id!, {
            attempts: item.attempts + 1,
          });
          console.error("Sync failed for item:", item.id, serializeSyncError(err));
        }
      }
    }

    try {
      const remaining = await db.syncQueue.toArray();
      if (remaining.length) {
        console.debug("Sync: remaining queue items:", remaining.map((r) => ({
          id: r.id,
          tableName: r.tableName,
          operation: r.operation,
          attempts: r.attempts,
        })));
      } else {
        console.debug("Sync: queue empty after run");
        recordSyncSuccess();
      }
    } catch (e) {
      console.debug("Sync: failed to read remaining queue", e);
    }
  } finally {
    syncInProgress = false;
  }
}

// Share the in-flight run with callers. This matters when a save queues an
// operation and immediately asks for a flush: queueOperation may already have
// started the same run in the background, and returning early would recreate
// the race where the screen navigates before Supabase accepts/rejects the save.
export function processSyncQueue(): Promise<void> {
  if (!activeSyncPromise) {
    activeSyncPromise = (async () => {
      do {
        syncRequestedWhileRunning = false;
        await runSyncQueue();
      } while (syncRequestedWhileRunning);
    })().finally(() => {
      activeSyncPromise = null;
    });
  }
  return activeSyncPromise;
}

// Download master data from cloud (run on login / when online). Session loads
// are session-scoped, so requests for different sessions must not share a
// promise and accidentally install the wrong load snapshot.
const masterDataInFlight = new Map<string, Promise<void>>();

export function downloadMasterData(sessionId?: string) {
  const requestKey = sessionId || "latest-session";
  const existingRequest = masterDataInFlight.get(requestKey);
  if (existingRequest) return existingRequest;
  const request = downloadMasterDataInternal(sessionId).finally(() => {
    if (masterDataInFlight.get(requestKey) === request) {
      masterDataInFlight.delete(requestKey);
    }
  });
  masterDataInFlight.set(requestKey, request);
  return request;
}

async function downloadMasterDataInternal(sessionId?: string) {
  const downloadId = `master-${Date.now()}`;
  console.log(`[TRACE-${downloadId}] downloadMasterData START`);
  const startTime = performance.now();

  try {
    console.log(`[TRACE-${downloadId}] Fetching products and shops from Supabase...`);
    const queryStart = performance.now();
    const [{ data: products }, { data: shops }] = await Promise.all([
      supabase.from("products").select("*").order("size_kg"),
      supabase
        .from("shops")
        .select("*")
        .order("route_order"),
    ]);
    const queryDuration = performance.now() - queryStart;
    console.log(`[TRACE-${downloadId}] Queries done in ${queryDuration.toFixed(0)}ms: products=${products?.length || 0}, shops=${shops?.length || 0}`);

    if (products) {
      const existingProducts = await db.products.toArray();
      const byRemoteId = new Map(existingProducts.filter((p) => p.remoteId).map((p) => [p.remoteId, p]));
      const bySignature = new Map(existingProducts.map((p) => [productSignature(p), p]));
      const byNameSize = new Map(existingProducts.map((p) => [
        `${normalizeKey(p.name)}|${String(p.size_kg ?? "")}`,
        p,
      ]));
      await db.products.bulkPut(
        products.map((p) => {
          const nameSizeKey = `${normalizeKey(p.name)}|${String(p.size_kg ?? "")}`;
          const existing = byRemoteId.get(p.id) || bySignature.get(productSignature(p)) || byNameSize.get(nameSizeKey);
          return {
            ...(existing || {}),
            ...p,
            remoteId: p.id,
            id: existing?.id,
          };
        })
      );
      console.log(`[TRACE-${downloadId}] Products bulkPut done: ${products.length} items`);
    }

    if (shops) {
      const bulkPutStart = performance.now();
      const existingShops = await db.shops.toArray();
      const byRemoteId = new Map(existingShops.filter((s) => s.remoteId).map((s) => [s.remoteId, s]));
      const bySignature = new Map(existingShops.map((s) => [shopSignature(s), s]));
      const byNameAddress = new Map(existingShops.map((s) => [
        `${normalizeKey(s.name)}|${normalizeKey(s.address)}`,
        s,
      ]));
      const shopsToStore = shops.map((s) => {
        const nameAddressKey = `${normalizeKey(s.name)}|${normalizeKey(s.address)}`;
        const existing = byRemoteId.get(s.id) || bySignature.get(shopSignature(s)) || byNameAddress.get(nameAddressKey);
        return {
          ...(existing || {}),
          ...s,
          remoteId: s.id,
          id: existing?.id,
        };
      });
      await db.shops.bulkPut(shopsToStore);
      const bulkPutDuration = performance.now() - bulkPutStart;
      console.log(`[TRACE-${downloadId}] Shops bulkPut done in ${bulkPutDuration.toFixed(0)}ms: ${shopsToStore.length} items`);
    }

    // Download truck loads for the active route session. Session date alone
    // can return stale rows from a prior/replaced session, and inserts without
    // session_id are invisible to session-scoped stock guards.
    const today = getColomboBusinessDate();
    try {
      const { data: activeSession } = sessionId
        ? { data: { id: sessionId } }
        : await supabase
            .from("route_sessions")
            .select("id")
            .eq("session_date", today)
            .in("status", ["active", "paused", "pending", "completed"])
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
      const loadQuery = supabase
        .from("truck_loads")
        .select("*")
        .eq("session_date", today);
      const { data: truckLoads, error: truckLoadError } = activeSession?.id
        ? await loadQuery.eq("session_id", activeSession.id)
        : await loadQuery;
      if (truckLoadError) throw truckLoadError;

      // Replace the local day's snapshot, including clearing it when the
      // server has no loads. Otherwise deleted/replaced rows remain active.
      const existing = await db.truckLoads
        .filter((tl: any) => tl.session_date === today)
        .toArray();
      await db.transaction("rw", db.truckLoads, async () => {
        await db.truckLoads.bulkDelete(existing.map((tl) => tl.id!).filter(Number.isFinite));
        if (truckLoads?.length) {
          await db.truckLoads.bulkAdd(
            truckLoads.map((tl: any) => ({ ...tl, remoteId: tl.id, id: undefined }))
          );
        }
      });
      console.log(`[TRACE-${downloadId}] Truck loads snapshot replaced: ${truckLoads?.length || 0} items`);
    } catch (e) {
      console.warn(`[TRACE-${downloadId}] Failed to download truck loads:`, e);
    }

    const totalDuration = performance.now() - startTime;
    console.log(`[TRACE-${downloadId}] downloadMasterData COMPLETE in ${totalDuration.toFixed(0)}ms`);
    recordSyncSuccess();
  } catch (err) {
    const totalDuration = performance.now() - startTime;
    console.error(`[TRACE-${downloadId}] downloadMasterData FAILED after ${totalDuration.toFixed(0)}ms:`, err);
    throw err;
  }
}

// Get sync queue status
export async function getSyncQueueStatus() {
  const queue = await db.syncQueue.toArray();
  return {
    pending: queue.length,
    items: queue,
  };
}
