import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import db, {
  Session as LocalSession,
  Payment as LocalPayment,
} from "../db/localDb";
import { supabase, logoutUser } from "../db/supabase";
import {
  getLastSyncAt,
  getSyncQueueStatus,
  queueOperation,
  shopSignature,
  productSignature,
} from "../sync/syncEngine";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { getColomboBusinessDate } from "../utils/businessDate";
import { useAuthStore } from "../store/useStore";

interface ShopProductSummary {
  sold: string;
  returned: string;
}

type ShopLoadState =
  | "loading"
  | "success"
  | "empty"
  | "error"
  | "offline_cached"
  | "offline_empty";

export default function DriverDashboard() {
  const currency = useAuthStore((s) => s.organization?.currency || "USD");
  const [shops, setShops] = useState<any[]>([]);
  const [session, setSession] = useState<any>(null);
  const [shopState, setShopState] = useState<ShopLoadState>("loading");
  const [sessionControl, setSessionControl] = useState<any>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [shopLoadError, setShopLoadError] = useState<string | null>(null);
  const [completedShops, setCompletedShops] = useState(new Set<number>());
  const [shopProductSummary, setShopProductSummary] = useState<
    Record<number, ShopProductSummary>
  >({});
  const [loading, setLoading] = useState(true);
  const [settlementShop, setSettlementShop] = useState<any>(null);
  const [settlementAmount, setSettlementAmount] = useState("");
  const [settlementNote, setSettlementNote] = useState("");
  const [settlingSaving, setSettlingSaving] = useState(false);
  const [outstandingMap, setOutstandingMap] = useState<
    Record<string, number>
  >({});
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(
    getLastSyncAt()
  );
  const [oldestPendingAge, setOldestPendingAge] = useState<number | null>(
    null
  );
  const [offlineFallbackUsed, setOfflineFallbackUsed] = useState(false);
  const [outstandingAgeMap, setOutstandingAgeMap] = useState<
    Record<
      string,
      { amount: number; daysSinceLastPayment: number }
    >
  >({});

  /*
   * IMPORTANT:
   *
   * These are intentionally separate.
   *
   * sessionRequestId:
   *   Tracks checkSessionControl() requests.
   *
   * dashboardRequestId:
   *   Tracks loadDashboard() requests.
   *
   * Previously both functions shared one counter. The session polling
   * incremented that counter while loadDashboard() was still running,
   * causing a valid shop load to be discarded as a "race condition".
   */
  const sessionRequestId = useRef(0);
  const dashboardRequestId = useRef(0);
  const dashboardLoadInFlight = useRef(false);
  const prevPendingSyncCount = useRef<number>(0);

  const isOnline = useOnlineStatus();
  const navigate = useNavigate();

  const today = getColomboBusinessDate();

  const getRemoteShopId = (shop: any) => shop?.remoteId || shop?.id;

  useEffect(() => {
    loadDashboard();
    refreshSyncStatus();

    let interval: number | null = null;

    const startPolling = () => {
      if (!interval) {
        checkSessionControl();
        refreshSyncStatus();

        interval = window.setInterval(() => {
          checkSessionControl();
          refreshSyncStatus();
        }, 15000);
      }
    };

    const stopPolling = () => {
      if (interval) {
        window.clearInterval(interval);
        interval = null;
      }
    };

    const handleFocus = () => {
      if (navigator.onLine) {
        checkSessionControl();
        // Returning from SaleEntry can happen after the queue has already
        // drained, so the pending-count transition is not guaranteed to
        // fire. Refresh the balance projection whenever the dashboard regains
        // focus so a newly-created credit sale immediately exposes Collect.
        db.shops.toArray().then((cachedShops) => {
          if (cachedShops.length > 0) {
            return loadOutstandingMap(cachedShops);
          }
          return undefined;
        }).catch((err: any) => {
          console.error("Outstanding refresh on dashboard focus failed:", err);
        });
      }
    };

    if (navigator.onLine) {
      startPolling();
    }

    window.addEventListener("focus", handleFocus);
    window.addEventListener("online", startPolling);
    window.addEventListener("offline", stopPolling);

    const routeSessionChannel = supabase
      .channel("driver-route-session-status")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "route_sessions",
        },
        () => {
          if (navigator.onLine) {
            checkSessionControl();
          }
        }
      )
      .subscribe();

    return () => {
      stopPolling();
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("online", startPolling);
      window.removeEventListener("offline", stopPolling);
      supabase.removeChannel(routeSessionChannel);

      /*
       * Invalidate any currently running dashboard/session request when
       * the component unmounts.
       */
      dashboardRequestId.current++;
      sessionRequestId.current++;
    };
  }, []);

  /*
   * Outstanding refresh after the sync queue drains (Bug #1):
   * loadOutstandingMap() may have run while processSyncQueue() was still
   * syncing a just-created sale/payment (cloud sale visible while the cloud
   * payment snapshot had not yet populated). Refresh the outstanding display
   * once pendingSyncCount transitions to 0 after having been > 0 -- i.e.,
   * exactly when the queue finishes draining. This only re-runs the existing
   * idempotent loadOutstandingMap(reads current shops]; it does not change
   * any outstanding math, keying, SaleEntry, syncEngine, or DB logic 
   *
   * Loop safety: this effect reacts only to pendingSyncCount / shops;
   * loadOutstandingMap only setOutstandingMap (a different slice of state),
   * so it cannot re-enter here -> no infinite loop 
   */
  useEffect(() => {
    const prev = prevPendingSyncCount.current;
    prevPendingSyncCount.current = pendingSyncCount;

    // Only refresh when the queue just moved from "pending work" -> "empty".
    if (
      pendingSyncCount === 0 &&
      prev > 0 &&
      shops.length > 0
    ) {
      loadOutstandingMap(shops).catch((err: any) => {
        console.error("Outstanding refresh after queue drain failed:", err);
      });
    }
  }, [pendingSyncCount, shops]);

  async function refreshSyncStatus() {
    try {
      const status = await getSyncQueueStatus();

      setPendingSyncCount(status.pending);
      setLastSyncAt(getLastSyncAt());

      const oldest =
        status.items?.length > 0
          ? status.items.reduce(
              (oldest, item) => {
                const age =
                  new Date().getTime() -
                  new Date(item.createdAt).getTime();

                return age > (oldest || 0) ? age : oldest;
              },
              0 as number | null
            )
          : null;

      setOldestPendingAge(oldest);
    } catch (err) {
      console.error("Failed to read sync queue status:", err);
    }
  }

  async function checkSessionControl(
    requestId = ++sessionRequestId.current
  ) {
    // If offline, try offline fallback.
    if (!navigator.onLine) {
      const localSession = await db.sessions
        .where("session_date")
        .equals(today)
        .first();

      if (requestId !== sessionRequestId.current) {
        return localSession;
      }

      setSessionError(null);

      if (localSession) {
        setOfflineFallbackUsed(true);

        setSessionControl({
          status: localSession.status || "active",
          id: localSession.remoteId,
        });

        return localSession;
      }

      setSessionControl(null);

      return null;
    }

    try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();

      if (authError) {
        throw authError;
      }

      if (!user) {
        throw new Error("Not authenticated");
      }

      const { data, error } = await supabase
        .from("route_sessions")
        .select("*")
        .eq("driver_id", user.id)
        .eq("session_date", today)
        .in("status", [
          "pending",
          "active",
          "paused",
          "completed",
        ])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        console.error("Driver route session query failed:", {
          category: error.code || "query_error",
          message: error.message,
          businessDate: today,
        });

        throw error;
      }

      console.info("Driver route session lookup:", {
        authenticated: true,
        driverId: user.id,
        businessDate: today,
        online: navigator.onLine,
        query: "route_sessions",
        sessionsFound: data ? 1 : 0,
        sessionId: data?.id || null,
        status: data?.status || null,
      });

      /*
       * IMPORTANT:
       * This counter only belongs to session-control requests.
       * It can no longer invalidate loadDashboard().
       */
      if (requestId !== sessionRequestId.current) {
        return data;
      }

      setSessionError(null);
      setSessionControl(data);

      return data;
    } catch (error) {
      console.error("Supabase route session read error:", error);

      if (requestId !== sessionRequestId.current) {
        return null;
      }

      setSessionError(
        error instanceof Error
          ? error.message
          : "Failed to load today's route session."
      );

      setSessionControl(null);

      return null;
    }
  }

  async function saveLocalSessionFromControl(
    controlSession: any
  ) {
    const sessionDate =
      controlSession?.session_date ||
      controlSession?.date ||
      today;

    const existing = controlSession?.id
      ? (
          (await db.sessions
            .where("remoteId")
            .equals(String(controlSession.id))
            .first()) ||
          (await db.sessions
            .where("session_date")
            .equals(sessionDate)
            .first())
        )
      : await db.sessions
          .where("session_date")
          .equals(sessionDate)
          .first();

    const sessionData: LocalSession = {
      ...(existing || {}),
      remoteId: controlSession?.id
        ? String(controlSession.id)
        : existing?.remoteId,
      session_date: sessionDate,
      status:
        controlSession?.status ||
        existing?.status ||
        "pending",
      createdAt:
        existing?.createdAt ||
        controlSession?.created_at ||
        new Date().toISOString(),
      completedAt:
        controlSession?.completed_at ||
        existing?.completedAt,
      synced: true,
    };

    if (existing?.id) {
      await db.sessions.update(existing.id, sessionData);

      return await db.sessions.get(existing.id);
    }

    const id = await db.sessions.add(sessionData);

    return await db.sessions.get(id);
  }

  async function syncShopsFromSupabase(): Promise<{
    success: boolean;
    count: number;
    error?: string;
  }> {
    const startTime = performance.now();
    const traceId = `dash-sync-${Date.now()}`;

    console.log(
      `[TRACE-${traceId}] DASHBOARD syncShopsFromSupabase START`
    );

    try {
      const queryStart = performance.now();

      const {
        data: remoteShops,
        error: queryError,
      } = await supabase
        .from("shops")
        .select(
          "id, name, owner_name, phone, address, route_order, is_active, session_active"
        )
        .order("route_order");

      const queryDuration = performance.now() - queryStart;

      console.log(
        `[TRACE-${traceId}] Query complete: ${queryDuration.toFixed(
          0
        )}ms`,
        {
          error: queryError?.message || null,
          rows: remoteShops?.length || 0,
        }
      );

      if (queryError) {
        console.error(
          `[TRACE-${traceId}] ERROR: Query failed`,
          queryError.message
        );

        return {
          success: false,
          count: 0,
          error: `Shop query failed: ${queryError.message}`,
        };
      }

      if (!remoteShops) {
        console.warn(
          `[TRACE-${traceId}] ERROR: Query returned null`
        );

        return {
          success: false,
          count: 0,
          error: "Shop query returned no data",
        };
      }

      if (remoteShops.length === 0) {
        console.info(
          `[TRACE-${traceId}] Valid empty: no shops from Supabase`
        );

        return {
          success: true,
          count: 0,
        };
      }

      const bulkPutStart = performance.now();

      const existingShops = await db.shops.toArray();

      const byRemoteId = new Map(
        existingShops
          .filter((s) => s.remoteId)
          .map((s) => [s.remoteId, s])
      );

      const byNameAddress = new Map(
        existingShops.map((s) => [
          `${String(s.name || "")
            .trim()
            .toLowerCase()}|${String(s.address || "")
            .trim()
            .toLowerCase()}`,
          s,
        ])
      );

      const bySignature = new Map(
        existingShops.map((s) => [shopSignature(s), s])
      );

      const shopsToStore = remoteShops.map((s: any) => {
        const nameAddressKey = `${String(s.name || "")
          .trim()
          .toLowerCase()}|${String(s.address || "")
          .trim()
          .toLowerCase()}`;

        const existing =
          byRemoteId.get(s.id) ||
          bySignature.get(shopSignature(s)) ||
          byNameAddress.get(nameAddressKey);

        return {
          ...(existing || {}),
          ...s,
          remoteId: s.id,
          id: existing?.id,
        };
      });

      await db.shops.bulkPut(shopsToStore);

      const bulkPutDuration =
        performance.now() - bulkPutStart;

      console.log(
        `[TRACE-${traceId}] bulkPut done: ${bulkPutDuration.toFixed(
          0
        )}ms, wrote ${shopsToStore.length} shops`
      );

      const totalDuration =
        performance.now() - startTime;

      console.log(
        `[TRACE-${traceId}] SUCCESS: ${totalDuration.toFixed(
          0
        )}ms total, ${shopsToStore.length} shops`
      );

      return {
        success: true,
        count: shopsToStore.length,
      };
    } catch (err) {
      console.error(
        `[TRACE-${traceId}] CAUGHT EXCEPTION:`,
        err
      );

      const errorMsg =
        err instanceof Error ? err.message : String(err);

      return {
        success: false,
        count: 0,
        error: `Shop sync failed: ${errorMsg}`,
      };
    }
  }

  async function syncProductsFromSupabase() {
    try {
      const {
        data: remoteProducts,
      } = await supabase
        .from("products")
        .select("*")
        .order("size_kg");

      if (
        remoteProducts &&
        remoteProducts.length > 0
      ) {
        const existingProducts =
          await db.products.toArray();

        const byRemoteId = new Map(
          existingProducts
            .filter((p) => p.remoteId)
            .map((p) => [p.remoteId, p])
        );

        const bySignature = new Map(
          existingProducts.map((p) => [
            productSignature(p),
            p,
          ])
        );

        const byNameSize = new Map(
          existingProducts.map((p) => [
            `${String(p.name || "")
              .trim()
              .toLowerCase()}|${String(
              p.size_kg ?? ""
            )}`,
            p,
          ])
        );

        await db.products.bulkPut(
          remoteProducts.map((p: any) => {
            const nameSizeKey = `${String(p.name || "")
              .trim()
              .toLowerCase()}|${String(
              p.size_kg ?? ""
            )}`;

            const existing =
              byRemoteId.get(p.id) ||
              bySignature.get(productSignature(p)) ||
              byNameSize.get(nameSizeKey);

            return {
              ...(existing || {}),
              ...p,
              remoteId: p.id,
              id: existing?.id,
            };
          })
        );
      }
    } catch (err) {
      console.error("Product sync error:", err);
    }
  }

  async function loadOutstandingMap(
    shopList: any[]
  ) {
    try {
      const [
        localSales,
        localPayments,
        localReturns,
      ] = await Promise.all([
        db.sales.toArray(),
        db.payments.toArray(),
        db.returns.toArray(),
      ]);

      const localBalanceMap: Record<
        string,
        number
      > = {};

      for (const sale of localSales) {
        const shopKey = String(sale.shopId);

        localBalanceMap[shopKey] =
          (localBalanceMap[shopKey] || 0) +
          Number(sale.unit_price) *
            Number(sale.quantity);
      }

      for (const payment of localPayments) {
        const shopKey = String(payment.shopId);

        localBalanceMap[shopKey] =
          (localBalanceMap[shopKey] || 0) -
          Number(payment.amount);
      }

      for (const returned of localReturns) {
        const shopKey = String(returned.shopId);

        localBalanceMap[shopKey] =
          (localBalanceMap[shopKey] || 0) -
          Number(returned.unit_price) *
            Number(returned.quantity);
      }

      if (navigator.onLine) {
        // Use the same authoritative balance source as the Outstanding page.
        // The previous dashboard path rebuilt debt from raw sales/payments/
        // returns and omitted administrative settlements, so the amount shown
        // on admin could differ from the amount that exposed the Collect button.
        try {
          const { data: cloudBalances, error: balanceError } =
            await supabase.rpc("driver_outstanding_balances");

          if (!balanceError && cloudBalances) {
            const remoteBalances = new Map<string, number>(
              (cloudBalances as any[]).map((row: any) => [
                String(row.shop_id),
                Math.max(0, Number(row.outstanding_amount || 0)),
              ])
            );
            const normalizeShopName = (value: unknown) =>
              String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
            const remoteBalancesByName = new Map<string, number>(
              (cloudBalances as any[]).map((row: any) => [
                normalizeShopName(row.shop_name),
                Math.max(0, Number(row.outstanding_amount || 0)),
              ])
            );
            const localBalances = new Map<string, number>();
            for (const sale of localSales.filter((row: any) => !row.voided_at && !row.voidedAt)) {
              const key = String(sale.shopId);
              localBalances.set(key, (localBalances.get(key) || 0) +
                Number((sale as any).total_amount ?? Number(sale.unit_price || 0) * Number(sale.quantity || 0)));
            }
            for (const payment of localPayments.filter((row: any) => !row.voided_at && !row.voidedAt)) {
              const key = String(payment.shopId);
              localBalances.set(key, (localBalances.get(key) || 0) - Number(payment.amount || 0));
            }
            for (const returned of localReturns.filter((row: any) => !row.voided_at && !row.voidedAt)) {
              const key = String(returned.shopId);
              localBalances.set(key, (localBalances.get(key) || 0) -
                Number((returned as any).total_loss ?? Number(returned.unit_price || 0) * Number(returned.quantity || 0)));
            }

            const localShopRemoteKey = new Map<string, string>();
            for (const shop of shopList) {
              if (shop.id != null) {
                localShopRemoteKey.set(
                  String(shop.id),
                  String(shop.remoteId || shop.id)
                );
              }
            }

            // The RPC is authoritative for synced rows. Overlay only local
            // rows that have not reached Supabase yet so the UI stays useful
            // during the short offline/reconnect window.
            for (const sale of localSales.filter((row: any) =>
              row.synced === false && !row.voided_at && !row.voidedAt
            )) {
              const key = localShopRemoteKey.get(String(sale.shopId)) || String(sale.shopId);
              remoteBalances.set(key, (remoteBalances.get(key) || 0) +
                Number((sale as any).total_amount ?? Number(sale.unit_price || 0) * Number(sale.quantity || 0)));
            }
            for (const payment of localPayments.filter((row: any) =>
              row.synced === false && !row.voided_at && !row.voidedAt
            )) {
              const key = localShopRemoteKey.get(String(payment.shopId)) || String(payment.shopId);
              remoteBalances.set(key, (remoteBalances.get(key) || 0) - Number(payment.amount || 0));
            }
            for (const returned of localReturns.filter((row: any) =>
              row.synced === false && !row.voided_at && !row.voidedAt
            )) {
              const key = localShopRemoteKey.get(String(returned.shopId)) || String(returned.shopId);
              remoteBalances.set(key, (remoteBalances.get(key) || 0) -
                Number((returned as any).total_loss ?? Number(returned.unit_price || 0) * Number(returned.quantity || 0)));
            }

            const map: Record<string, number> = {};
            for (const shop of shopList) {
              const remoteKey = String(shop.remoteId || shop.id);
              const nameKey = normalizeShopName(shop.name);
              const hasRemoteIdBalance = remoteBalances.has(remoteKey);
              const matchedBalance = hasRemoteIdBalance
                ? remoteBalances.get(remoteKey)
                : remoteBalancesByName.get(nameKey);
              // If the cached shop has no remote UUID yet, keep its local
              // balance visible so a debt cannot hide the collection action.
              const balance = matchedBalance !== undefined
                ? matchedBalance
                : localBalances.get(String(shop.id)) || 0;
              map[String(shop.id)] = Math.max(0, Number(balance));
            }
            setOutstandingMap(map);
            return;
          }

          if (balanceError) {
            console.warn("Authoritative outstanding RPC unavailable; using fallback balance query", balanceError);
          }
        } catch (error) {
          console.warn("Authoritative outstanding RPC failed; using fallback balance query", error);
        }

        try {
          const [
            {
              data: cloudSales,
              error: salesError,
            },
            {
              data: cloudPayments,
              error: paymentsError,
            },
            {
              data: cloudReturns,
              error: returnsError,
            },
          ] = await Promise.all([
            supabase
              .from("sales")
              .select(
                "shop_id, total_amount, quantity, unit_price"
              ),
            supabase
              .from("payments")
              .select("shop_id, amount"),
            supabase
              .from("returns")
              .select(
                "shop_id, quantity, unit_price"
              ),
          ]);

          if (
            !salesError &&
            !paymentsError &&
            !returnsError
          ) {
            const mergedBalances = new Map<
              string,
              number
            >();

            for (const sale of cloudSales || []) {
              const key = String(sale.shop_id);

              const total = Number(
                sale.total_amount ??
                  Number(sale.quantity || 0) *
                    Number(sale.unit_price || 0)
              );

              mergedBalances.set(
                key,
                (mergedBalances.get(key) || 0) +
                  total
              );
            }

            for (const payment of cloudPayments || []) {
              const key = String(payment.shop_id);

              mergedBalances.set(
                key,
                (mergedBalances.get(key) || 0) -
                  Number(payment.amount || 0)
              );
            }

            for (const returned of cloudReturns || []) {
              const key = String(returned.shop_id);

              const total =
                Number(returned.quantity || 0) *
                Number(returned.unit_price || 0);

              mergedBalances.set(
                key,
                (mergedBalances.get(key) || 0) -
                  total
              );
            }

            const unsyncedPayments =
              localPayments.filter(
                (p) => p.synced === false
              );

            const unsyncedSales =
              localSales.filter(
                (s) => s.synced === false
              );

            const unsyncedReturns =
              localReturns.filter(
                (r) => r.synced === false
              );

            // Canonical remote-shop-key merge: map each local unsynced record to
            // its shop's remote (cloud) UUID so it offsets cloud balances under the
            // SAME key. Otherwise an unsynced local full-payment would be stored
            // under the numeric Dexie shopId and never reduce the cloud balance
            // (which is keyed by remote shop_id)   showing full outstanding even
            // after full payment.
            const localShopRemoteKey = new Map<
              string,
              string
            >();
            for (const shop of shopList) {
              if (shop.id != null) {
                localShopRemoteKey.set(
                  String(shop.id),
                  String(shop.remoteId || shop.id)
                );
              }
            }

            for (const sale of unsyncedSales) {
              const shopKey =
                localShopRemoteKey.get(
                  String(sale.shopId)
                ) ?? String(sale.shopId);

              const total =
                Number(sale.unit_price) *
                Number(sale.quantity);

              mergedBalances.set(
                shopKey,
                (mergedBalances.get(shopKey) || 0) +
                  total
              );
            }

            for (const payment of unsyncedPayments) {
              const shopKey =
                localShopRemoteKey.get(
                  String(payment.shopId)
                ) ?? String(payment.shopId);

              mergedBalances.set(
                shopKey,
                (mergedBalances.get(shopKey) || 0) -
                  Number(payment.amount)
              );
            }

            for (const returned of unsyncedReturns) {
              const shopKey =
                localShopRemoteKey.get(
                  String(returned.shopId)
                ) ?? String(returned.shopId);

              const total =
                Number(returned.unit_price) *
                Number(returned.quantity);

              mergedBalances.set(
                shopKey,
                (mergedBalances.get(shopKey) || 0) -
                  total
              );
            }

            const map: Record<
              string,
              number
            > = {};

            for (const shop of shopList) {
              const localKey = String(shop.id);
              const remoteKey = String(
                shop.remoteId || shop.id
              );

              const balance =
                mergedBalances.get(remoteKey) ??
                localBalanceMap[localKey] ??
                0;

              map[localKey] = Math.max(
                0,
                balance
              );
            }

            setOutstandingMap(map);

            return;
          }
        } catch {
          // Cloud fetch failed   fall through
          // to local-only below.
        }
      }

      const map: Record<string, number> = {};

      for (const shop of shopList) {
        const shopKey = String(
          shop.id || shop.remoteId
        );

        map[shopKey] = Math.max(
          0,
          localBalanceMap[shopKey] || 0
        );
      }

      setOutstandingMap(map);
    } catch (err) {
      console.error(
        "Outstanding map build error:",
        err
      );
    }
  }

  async function buildShopProductSummary(
    sales: any[],
    returns: any[]
  ) {
    const products = await db.products.toArray();

    const productMap = new Map(
      products.map((p) => [p.id as number, p])
    );

    const soldByShop: Record<
      number,
      Record<
        number,
        { name: string; qty: number }
      >
    > = {};

    const returnedByShop: Record<
      number,
      Record<
        number,
        { name: string; qty: number }
      >
    > = {};

    for (const sale of sales) {
      const product = productMap.get(
        sale.productId
      );

      if (!product) continue;

      soldByShop[sale.shopId] ??= {};

      const e =
        soldByShop[sale.shopId][
          sale.productId
        ];

      if (e) {
        e.qty += sale.quantity;
      } else {
        soldByShop[sale.shopId][
          sale.productId
        ] = {
          name: product.name,
          qty: sale.quantity,
        };
      }
    }

    for (const ret of returns) {
      const product = productMap.get(
        ret.productId
      );

      if (!product) continue;

      returnedByShop[ret.shopId] ??= {};

      const e =
        returnedByShop[ret.shopId][
          ret.productId
        ];

      if (e) {
        e.qty += ret.quantity;
      } else {
        returnedByShop[ret.shopId][
          ret.productId
        ] = {
          name: product.name,
          qty: ret.quantity,
        };
      }
    }

    const summary: Record<
      number,
      ShopProductSummary
    > = {};

    for (const [shopId, prods] of Object.entries(
      soldByShop
    )) {
      summary[Number(shopId)] = {
        sold: Object.values(prods)
          .map(
            (i) => `${i.qty}x ${i.name}`
          )
          .join(", "),
        returned: "",
      };
    }

    for (const [
      shopId,
      prods,
    ] of Object.entries(returnedByShop)) {
      const id = Number(shopId);

      summary[id] ??= {
        sold: "",
        returned: "",
      };

      summary[id].returned =
        Object.values(prods)
          .map(
            (i) => `${i.qty}x ${i.name}`
          )
          .join(", ");
    }

    return summary;
  }

  async function loadDashboard() {
    if (dashboardLoadInFlight.current) {
      console.debug("Dashboard load skipped because another load is already running");
      return;
    }
    dashboardLoadInFlight.current = true;
    /*
     * IMPORTANT:
     *
     * This counter is independent from sessionRequestId.
     * Session polling can therefore happen while this function is
     * running without invalidating this dashboard request.
     */
    const requestId =
      ++dashboardRequestId.current;

    const loadId = `load-${Date.now()}`;

    console.log(
      `[TRACE-${loadId}] loadDashboard START, requestId=${requestId}`
    );

    setLoading(true);
    setShopState("loading");
    setShopLoadError(null);

    try {
      setSessionError(null);
      setShopLoadError(null);

      let remoteSession = null;

      let shopSyncResult: {
        success: boolean;
        count: number;
        error?: string;
      } = {
        success: true,
        count: 0,
      };

      console.log(
        `[TRACE-${loadId}] Online=${navigator.onLine}`
      );

      if (navigator.onLine) {
        console.log(
          `[TRACE-${loadId}] Calling syncShopsFromSupabase`
        );

        shopSyncResult =
          await syncShopsFromSupabase();

        console.log(
          `[TRACE-${loadId}] syncShopsFromSupabase returned:`,
          {
            success: shopSyncResult.success,
            count: shopSyncResult.count,
            error: shopSyncResult.error,
          }
        );

        await syncProductsFromSupabase();

        /*
         * This may update sessionRequestId, but that is now completely
         * separate from dashboardRequestId.
         */
        remoteSession =
          await checkSessionControl();

        if (!shopSyncResult.success) {
          console.warn(
            `[TRACE-${loadId}] Shop sync failed online:`,
            shopSyncResult.error
          );

          setShopLoadError(
            shopSyncResult.error ||
              "Failed to load shops from server"
          );
        }
      } else {
        const localSession = await db.sessions
          .where("session_date")
          .equals(today)
          .first();

        if (!localSession) {
          const sessionData: LocalSession = {
            session_date: today,
            status: "active",
            createdAt: new Date().toISOString(),
            synced: false,
          };

          const id =
            await db.sessions.add(sessionData);

          const createdSession =
            await db.sessions.get(id);

          setSession(createdSession);
          setOfflineFallbackUsed(true);

          setSessionControl({
            status: "active",
          });
        } else {
          setSession(localSession);
          setOfflineFallbackUsed(true);

          setSessionControl({
            status:
              localSession.status || "active",
          });
        }
      }

      /*
       * Load shops from local database.
       *
       * This is intentionally done AFTER the cloud sync.
       * The previous Android trace proved this query returns the
       * correct shops.
       */
      console.log(
        `[TRACE-${loadId}] Querying Dexie shops (filter: is_active=true && session_active!=false)`
      );

      const allShops = await db.shops
        .filter(
          (s) =>
            s.is_active === true &&
            s.session_active !== false
        )
        .sortBy("route_order");

      console.log(
        `[TRACE-${loadId}] Dexie query returned ${allShops.length} shops`
      );

      let resolvedShopState: ShopLoadState;

      if (!navigator.onLine) {
        resolvedShopState =
          allShops.length > 0
            ? "offline_cached"
            : "offline_empty";
      } else if (shopSyncResult.success) {
        resolvedShopState =
          allShops.length > 0
            ? "success"
            : "empty";
      } else {
        resolvedShopState = "error";
      }

      console.log(
        `[TRACE-${loadId}] Calling setShops with ${allShops.length} shops, state=${resolvedShopState}`
      );

      setShops(allShops);
      setShopState(resolvedShopState);

      await loadOutstandingMap(allShops);

      const todaySession = navigator.onLine
        ? remoteSession
          ? await saveLocalSessionFromControl(
              remoteSession
            )
          : null
        : await db.sessions
            .where("session_date")
            .equals(today)
            .first();

      setSession(todaySession);

      if (todaySession) {
        const [
          todaySales,
          todayReturns,
        ] = await Promise.all([
          db.sales
            .where("sessionId")
            .equals(todaySession.id!)
            .toArray(),

          db.returns
            .where("sessionId")
            .equals(todaySession.id!)
            .toArray(),
        ]);

        setCompletedShops(
          new Set(
            todaySales.map(
              (s) => s.shopId
            )
          )
        );

        setShopProductSummary(
          await buildShopProductSummary(
            todaySales,
            todayReturns
          )
        );
      } else {
        setCompletedShops(new Set());
        setShopProductSummary({});
      }

      console.log(
        `[TRACE-${loadId}] loadDashboard COMPLETE`
      );
    } catch (err) {
      console.error(
        `[TRACE-${loadId}] loadDashboard ERROR:`,
        err
      );

      setSessionError(
        err instanceof Error
          ? err.message
          : "Failed to load today's route session."
      );

      setSessionControl(null);
      setSession(null);
      setShops([]);
      setShopState("error");
      setShopLoadError(
        err instanceof Error
          ? err.message
          : "Failed to load shops for today's route."
      );
    } finally {
      // The in-flight guard prevents concurrent dashboard loads. Therefore
      // this request always owns cleanup and must resolve the UI state.
      setLoading(false);
      setShopState((current) =>
        current === "loading"
          ? navigator.onLine
            ? "error"
            : "offline_empty"
          : current
      );

      console.log(
        `[TRACE-${loadId}] loadDashboard FINALLY`
      );
      dashboardLoadInFlight.current = false;
    }
  }

  async function isCloudSessionActive(): Promise<boolean> {
    if (!navigator.onLine) {
      return session?.status === "active";
    }

    const remoteId =
      sessionControl?.id ||
      session?.remoteId ||
      null;

    if (!remoteId) {
      return false;
    }

    const {
      data,
      error,
    } = await supabase
      .from("route_sessions")
      .select("status")
      .eq("id", remoteId)
      .single();

    if (error || !data) {
      return false;
    }

    return data.status === "active";
  }

  async function handleRecordSettlement() {
    if (
      !settlementShop ||
      !settlementAmount ||
      parseFloat(settlementAmount) <= 0
    ) {
      return;
    }

    setSettlingSaving(true);

    try {
      const active =
        await isCloudSessionActive();

      if (!active) {
        alert(
          "Route is not active. Payments are disabled until the route is active."
        );

        setSettlingSaving(false);

        return;
      }

      const amount =
        parseFloat(settlementAmount);

      const timestamp =
        new Date().toISOString();

      const remoteSessionId =
        sessionControl?.id ||
        session?.remoteId;

      if (!remoteSessionId) {
        alert(
          "No synced route session is available. Return to the dashboard while online before recording this payment."
        );

        setSettlingSaving(false);

        return;
      }

      const operationId =
        crypto.randomUUID();

      const paymentData: LocalPayment = {
        sessionId: session?.id as number,
        shopId:
          settlementShop.id as number,
        amount,
        payment_type: "outstanding",
        notes: `Driver collected outstanding: ${
          settlementNote || ""
        }`,
        paid_at: timestamp,
        synced: false,
        localId: operationId,
      };

      const localDbId =
        await db.payments.add(
          paymentData
        );

      await queueOperation(
        "payments",
        "insert",
        {
          ...paymentData,
          session_id:
            remoteSessionId,
          localDbId,
        }
      );

      setOutstandingMap((m) => ({
        ...m,
        [settlementShop.id]:
          Math.max(
            0,
            (m[settlementShop.id] ||
              0) - amount
          ),
      }));

      refreshSyncStatus();

      alert(
        `Settlement of ${currency} ${amount.toFixed(
          2
        )} recorded for ${
          settlementShop.name
        }`
      );

      setSettlementShop(null);
      setSettlementAmount("");
      setSettlementNote("");
    } catch (err: any) {
      alert(
        "Failed to record settlement: " +
          err.message
      );
    } finally {
      setSettlingSaving(false);
    }
  }

  async function handleLogout() {
    try {
      await logoutUser();
    } catch {
      // Ignore logout errors.
    }

    navigate("/");
  }

  const sessionStatus =
    sessionControl?.status;

  const isBlocked = !(
    sessionStatus === "active" ||
    (!isOnline &&
      session?.status === "active")
  );

  const progress = shops.length
    ? Math.round(
        (completedShops.size /
          shops.length) *
          100
      )
    : 0;

  const hasStuckSync =
    oldestPendingAge !== null &&
    oldestPendingAge >
      2 * 60 * 60 * 1000;

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      {/* Header */}
      <div className="bg-white border-b px-4 py-4 sticky top-0 z-10 shadow-sm">
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-xs font-bold tracking-wide text-gray-500 mb-1">AKASHI PRODUCTS</div>
            <h1 className="text-2xl font-bold text-gray-900">
              {offlineFallbackUsed
                ? "Today's Route (Offline)"
                : "Today's Route"}
            </h1>

            <p className="text-sm text-gray-500 mt-1">
              {new Date().toLocaleDateString(
                "en-US",
                {
                  weekday: "long",
                  month: "short",
                  day: "numeric",
                }
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div
              className={`px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1 ${
                isOnline
                  ? "bg-green-100 text-green-700"
                  : "bg-orange-100 text-orange-700"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isOnline
                    ? "bg-green-600"
                    : "bg-orange-600"
                }`}
              />

              {isOnline
                ? "Online"
                : "Offline"}
            </div>

            <button
              onClick={handleLogout}
              className="px-3 py-1 text-sm text-gray-600 hover:text-gray-900"
            >
              Logout
            </button>
          </div>
        </div>

        {/* Offline fallback banner */}
        {offlineFallbackUsed &&
          !isOnline && (
            <div className="rounded-lg px-3 py-2 mb-2 text-xs font-medium bg-orange-50 text-orange-700 border border-orange-200">
                 Offline mode: session auto-created. Sync when reconnected.
            </div>
          )}

        {/* Session status banner */}
        {isOnline &&
          sessionControl &&
          sessionControl.status && (
            <div
              className={`rounded-lg px-3 py-2 mb-2 text-xs font-medium ${
                sessionControl.status ===
                "active"
                  ? "bg-green-50 text-green-700"
                  : sessionControl.status ===
                    "paused"
                  ? "bg-yellow-50 text-yellow-700"
                  : sessionControl.status ===
                    "completed"
                  ? "bg-blue-50 text-blue-700"
                  : "bg-gray-50 text-gray-600"
              }`}
            >
              {sessionControl.status ===
                "active" &&
                "  Route active   you can record sales"}

              {sessionControl.status ===
                "paused" &&
                "  Route paused by admin   please wait"}

              {sessionControl.status ===
                "completed" &&
                "  Route ended for today"}

              {sessionControl.status ===
                "pending" &&
                "  Route not started yet   waiting for admin"}
            </div>
          )}

        {/* Sync queue status */}
        <div
          className={`rounded-lg px-3 py-2 mb-2 text-xs font-medium ${
            hasStuckSync
              ? "bg-red-50 text-red-700 border border-red-200"
              : !isOnline
              ? "bg-orange-50 text-orange-700"
              : pendingSyncCount > 0
              ? "bg-amber-50 text-amber-700"
              : "bg-green-50 text-green-700"
          }`}
        >
          {hasStuckSync
            ? `   ${pendingSyncCount} change${
                pendingSyncCount === 1
                  ? ""
                  : "s"
              } pending sync   oldest is >2 hours old! Go online to sync.`
            : !isOnline
            ? `Offline mode: ${pendingSyncCount} change${
                pendingSyncCount === 1
                  ? ""
                  : "s"
              } waiting to sync`
            : pendingSyncCount > 0
            ? `${pendingSyncCount} local change${
                pendingSyncCount === 1
                  ? ""
                  : "s"
              } pending cloud sync`
            : "All changes synced with cloud"}
        </div>

        <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px]">
          <span
            className={`rounded-full px-2.5 py-1 font-semibold ${
              isOnline
                ? "bg-slate-900 text-white"
                : "bg-slate-200 text-slate-700"
            }`}
          >
            Local view
          </span>

          <span
            className={`rounded-full px-2.5 py-1 font-semibold ${
              isOnline
                ? "bg-emerald-100 text-emerald-700"
                : "bg-orange-100 text-orange-700"
            }`}
          >
            Cloud sync{" "}
            {lastSyncAt
              ? `  ${new Date(
                  lastSyncAt
                ).toLocaleString()}`
              : "  not yet synced"}
          </span>
        </div>

        {isOnline &&
          sessionError && (
            <div className="rounded-lg px-3 py-2 mb-2 text-xs font-medium bg-red-50 text-red-700 border border-red-200">
              Unable to load today's route:{" "}
              {sessionError}
            </div>
          )}

        {isOnline &&
          shopLoadError && (
            <div className="rounded-lg px-3 py-2 mb-2 text-xs font-medium bg-red-50 text-red-700 border border-red-200">
              Unable to load shops:{" "}
              {shopLoadError}
            </div>
          )}

        {isOnline &&
          !sessionControl &&
          !sessionError && (
            <div className="rounded-lg px-3 py-2 mb-2 text-xs font-medium bg-gray-50 text-gray-500">
                No route session started yet
              for {today}.
            </div>
          )}

        <div className="flex justify-between text-xs mb-1">
          <span className="text-gray-500">
            Shops visited
          </span>

          <span className="font-semibold text-gray-900">
            {completedShops.size} /{" "}
            {shops.length}
          </span>
        </div>

        <div className="h-2.5 bg-gray-200 rounded-full overflow-hidden">
          <div
            className="h-2.5 bg-black transition-all duration-300"
            style={{
              width: `${progress}%`,
            }}
          />
        </div>
      </div>

      {/* Shops List */}
      <div className="px-4 py-4 space-y-2">
        {shopState === "loading" ? (
          <div className="text-center py-12">
            <p className="text-gray-500 text-sm">
              Loading shops...
            </p>
          </div>
        ) : shopState === "error" ? (
          <div className="bg-white rounded-lg border-2 border-dashed border-red-300 p-8 text-center">
            <p className="text-red-600 text-sm font-medium mb-2">
                Unable to load shops
            </p>

            <p className="text-gray-500 text-xs mb-3">
              {shopLoadError ||
                "The server could not be reached. Check your connection and try again."}
            </p>

            <button
              onClick={loadDashboard}
              className="px-4 py-2 bg-black text-white text-sm rounded-lg"
            >
              Retry
            </button>
          </div>
        ) : shopState === "empty" ? (
          <div className="bg-white rounded-lg border-2 border-dashed border-gray-300 p-8 text-center">
            <p className="text-gray-500 text-sm mb-3">
              No shops assigned for today's route
            </p>

            <p className="text-gray-400 text-xs mb-3">
              Ask your admin to assign shops to this driver for today's route.
            </p>

            <button
              onClick={loadDashboard}
              className="px-4 py-2 bg-black text-white text-sm rounded-lg"
            >
              Refresh
            </button>
          </div>
        ) : shopState ===
          "offline_empty" ? (
          <div className="bg-white rounded-lg border-2 border-dashed border-orange-300 p-8 text-center">
            <p className="text-orange-700 text-sm font-medium mb-2">
                 No cached shops available
            </p>

            <p className="text-gray-500 text-xs mb-3">
              You are offline and no shops are
              saved locally. Go online and
              refresh.
            </p>

            <button
              onClick={loadDashboard}
              className="px-4 py-2 bg-black text-white text-sm rounded-lg"
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            {shopState ===
              "offline_cached" && (
              <div className="rounded-lg px-3 py-2 mb-2 text-xs font-medium bg-orange-50 text-orange-700 border border-orange-200">
                   Showing cached shops   updates
                will sync when you are back online.
              </div>
            )}

            {shops.map((shop, idx) => {
              // Balances are normally keyed by the local Dexie id, but an
              // offline/cached shop may only have its remote id available.
              // Check both keys so a real debt cannot hide the action button.
              const outstanding = Number(
                outstandingMap[String(shop.id)] ??
                  outstandingMap[String(shop.remoteId)] ??
                  shop.outstanding_amount ??
                  shop.outstanding ??
                  shop.debt ??
                  0
              );
              const hasOutstanding = outstanding > 0.009;

              const isDone =
                completedShops.has(
                  shop.id
                );

              return (
                <div
                  key={shop.id}
                  className={`bg-white rounded-xl border p-4 transition-all ${
                    isDone
                      ? "opacity-70 border-green-200"
                      : "border-gray-200"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 ${
                          isDone
                            ? "bg-green-100 text-green-700"
                            : "bg-gray-100 text-gray-700"
                        }`}
                      >
                        {isDone
                          ? " "
                          : shop.route_order ||
                            idx + 1}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-gray-900 truncate">
                          {shop.name}
                        </p>

                        {shop.address && (
                          <p className="text-xs text-gray-500 truncate">
                            {shop.address}
                          </p>
                        )}

                        {hasOutstanding && (
                          <p className="text-xs text-red-600 font-medium mt-0.5">
                            Outstanding: {currency}{" "}
                            {outstanding.toFixed(
                              2
                            )}
                          </p>
                        )}

                        {shopProductSummary[
                          shop.id
                        ] && (
                          <div className="mt-1 text-xs text-gray-500">
                            {shopProductSummary[
                              shop.id
                            ].sold && (
                              <p>
                                Sold:{" "}
                                {
                                  shopProductSummary[
                                    shop.id
                                  ].sold
                                }
                              </p>
                            )}

                            {shopProductSummary[
                              shop.id
                            ].returned && (
                              <p>
                                Returned:{" "}
                                {
                                  shopProductSummary[
                                    shop.id
                                  ].returned
                                }
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5 flex-shrink-0">
                      {shop.phone && String(shop.phone).replace(/[^\d+*#,;]/g, "") && (
                        <a
                          href={`tel:${String(shop.phone).replace(/[^\d+*#,;]/g, "")}`}
                          aria-label={`Call ${shop.name}`}
                          className="px-4 py-2 text-sm font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg text-center hover:bg-emerald-100 active:scale-95"
                        >
                          Call
                        </a>
                      )}
                      <button
                        onClick={() => {
                          if (isBlocked) {
                            alert(
                              sessionStatus ===
                                "paused"
                                ? "Route is paused. Please wait for admin to resume."
                                : sessionStatus ===
                                  "completed"
                                ? "Route has ended for today."
                                : "Route not started. Contact admin."
                            );

                            return;
                          }

                          navigate(
                            `/driver/shop/${shop.id}`,
                            {
                              state: {
                                shop,
                                sessionId:
                                  session?.id,
                                remoteSessionId:
                                  sessionControl?.id ||
                                  session?.remoteId,
                                editMode: isDone,
                              },
                            }
                          );
                        }}
                        className={`px-4 py-2 text-sm font-medium rounded-lg transition-all active:scale-95 ${
                          isBlocked
                            ? "bg-gray-200 text-gray-400 cursor-not-allowed"
                            : "bg-black text-white hover:bg-gray-800"
                        }`}
                      >
                        {isDone
                          ? "Edit"
                          : "Serve"}
                      </button>

                      <button
                        type="button"
                        disabled={isBlocked || !hasOutstanding}
                        onClick={() => {
                          if (isBlocked) {
                            alert(
                              sessionStatus === "paused"
                                ? "Route is paused. Please wait for admin to resume."
                                : sessionStatus === "completed"
                                  ? "Route has ended for today."
                                  : "Route not started. Contact admin."
                            );
                            return;
                          }
                          if (!hasOutstanding) return;
                          setSettlementShop(shop);
                          setSettlementAmount(outstanding.toFixed(2));
                        }}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg border active:scale-95 ${
                          isBlocked || !hasOutstanding
                            ? "border-gray-200 text-gray-400 cursor-not-allowed"
                            : "border-red-200 text-red-600 hover:bg-red-50"
                        }`}
                      >
                        Collect
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* Bottom Navigation */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white px-4 py-4">
        <div className="max-w-6xl mx-auto grid grid-cols-4 gap-2">
          <button
            onClick={() =>
              navigate(
                "/driver/summary",
                {
                  state: {
                    sessionId:
                      session?.id,
                    remoteSessionId:
                      sessionControl?.id ||
                      session?.remoteId,
                  },
                }
              )
            }
            className="rounded-3xl bg-slate-900 px-2 py-4 text-center text-xs font-semibold text-white shadow-sm hover:bg-slate-800"
          >
            Day Summary
          </button>

          <button
            onClick={() =>
              navigate(
                "/driver/outstanding"
              )
            }
            className="rounded-3xl bg-rose-600 px-2 py-4 text-center text-xs font-semibold text-white shadow-sm hover:bg-rose-700"
          >
            Outstanding
          </button>

          <button
            onClick={() =>
              navigate(
                "/driver/add-lead"
              )
            }
            className="rounded-3xl bg-emerald-600 px-2 py-4 text-center text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
          >
            + New Shop
          </button>

          <button
            onClick={() =>
              navigate(
                "/driver/expense"
              )
            }
            className="rounded-3xl bg-slate-900 px-2 py-4 text-center text-xs font-semibold text-white shadow-sm hover:bg-slate-800"
          >
            + Expense
          </button>
        </div>
      </div>

      {/* Settlement modal */}
      {settlementShop && (
        <div className="fixed inset-0 bg-black/50 flex items-end z-50">
          <div className="w-full bg-white rounded-t-2xl p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="font-bold text-gray-900">
                  Collect Outstanding
                </h3>

                <p className="text-sm text-gray-500">
                  {settlementShop.name}
                </p>
              </div>

              <button
                onClick={() =>
                  setSettlementShop(null)
                }
                className="text-gray-500 text-2xl"
              >
                 
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-gray-500 block mb-1">
                  Amount ({currency})
                </label>

                <input
                  type="number"
                  className="w-full h-12 px-3 border rounded-xl text-lg font-bold"
                  value={settlementAmount}
                  onChange={(e) =>
                    setSettlementAmount(
                      e.target.value
                    )
                  }
                />
              </div>

              <div>
                <label className="text-xs text-gray-500 block mb-1">
                  Notes (optional)
                </label>

                <input
                  type="text"
                  placeholder="e.g. Cash collected, partial payment..."
                  className="w-full h-10 px-3 border rounded-xl text-sm"
                  value={settlementNote}
                  onChange={(e) =>
                    setSettlementNote(
                      e.target.value
                    )
                  }
                />
              </div>

              <button
                onClick={
                  handleRecordSettlement
                }
                disabled={
                  settlingSaving ||
                  !settlementAmount
                }
                className="w-full h-14 bg-black text-white rounded-xl font-semibold text-lg disabled:opacity-50"
              >
                {settlingSaving
                  ? "Saving..."
                  : `Record ${currency} ${parseFloat(
                      settlementAmount ||
                        "0"
                    ).toFixed(2)}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
