import { useEffect, useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import db from "../db/localDb";
import { supabase } from "../db/supabase";
import { queueOperation } from "../sync/syncEngine";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { getColomboBusinessDate } from "../utils/businessDate";
import { useAuthStore } from "../store/useStore";

interface ShopDebt {
  shopId: string;
  localShopId?: number;
  shopName: string;
  ownerName?: string;
  address?: string;
  outstandingAmount: number;
  lastTransactionAt?: string;
}

export default function DriverOutstandingPage() {
  const currency = useAuthStore((s) => s.organization?.currency || "USD");
  const navigate = useNavigate();
  const isOnline = useOnlineStatus();

  const [debts, setDebts] = useState<ShopDebt[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [tab, setTab] = useState<"owed" | "all">("owed");
  const [sessionControl, setSessionControl] = useState<any>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);

  const [sessionId, setSessionId] = useState<number | null>(null);
  const [localSession, setLocalSession] = useState<any>(null);

  const [collectingShop, setCollectingShop] = useState<ShopDebt | null>(null);
  const [collectAmount, setCollectAmount] = useState("");
  const [collectNote, setCollectNote] = useState("");
  const [showKeypad, setShowKeypad] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    loadSession();
    loadDebts();
    checkRemoteSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline]);

  useEffect(() => {
    if (!isOnline) return;

    const channel = supabase
      .channel("driver-outstanding-route-session-status")
      .on("postgres_changes", { event: "*", schema: "public", table: "route_sessions" }, () => {
        checkRemoteSession();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [isOnline]);

  async function checkRemoteSession() {
    if (!isOnline) { setSessionChecked(true); return; }
    const today = getColomboBusinessDate();
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!user) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("route_sessions")
        .select("*")
        .eq("driver_id", user.id)
        .eq("session_date", today)
        .in("status", ["pending", "active", "paused", "completed"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      setSessionError(null);
      setSessionControl(data);
    } catch (error) {
      console.error("Supabase route session read error:", error);
      setSessionError(error instanceof Error ? error.message : "Failed to load today's route session.");
      setSessionControl(null);
    } finally {
      setSessionChecked(true);
    }
  }

  async function loadSession() {
    try {
      const today = getColomboBusinessDate();
      const sessions = await db.sessions
        .filter((s) => s.session_date === today && s.status === "active")
        .toArray();
      if (sessions.length > 0 && sessions[0].id != null) {
        setSessionId(sessions[0].id!);
        setLocalSession(sessions[0]);
      } else {
        setSessionId(null);
        setLocalSession(null);
      }
    } catch (err) {
      console.error("loadSession error", err);
    }
  }

  async function loadDebts() {
    setIsLoading(true);
    try {
      if (isOnline) {
        const [
          localShops,
          { data: cloudShops, error: shopsError },
          { data: cloudBalances, error: balancesError },
        ] = await Promise.all([
          db.shops.toArray(),
          supabase
            .from("shops")
            .select("id, name, owner_name, address, route_order, is_active, session_active")
            .order("route_order"),
          supabase.rpc("driver_outstanding_balances"),
        ]);

        if (shopsError) throw shopsError;
        if (balancesError) throw balancesError;

        const localByRemoteId = new Map(
          localShops
            .filter((shop: any) => shop.remoteId)
            .map((shop: any) => [String(shop.remoteId), shop])
        );

        const balances = new Map<string, { amount: number; lastTransactionAt?: string }>(
          (cloudBalances || []).map((row: any) => [String(row.shop_id), {
            amount: Number(row.outstanding_amount || 0),
            lastTransactionAt: row.last_transaction_at || undefined,
          }])
        );

        // The queue may finish after this screen loads. Overlay local
        // unsynced financial rows so a newly saved credit sale is visible
        // immediately, then let the next refresh replace it with the RPC
        // projection once Supabase has accepted the rows.
        const [localSales, localPayments, localReturns] = await Promise.all([
          db.sales.toArray(),
          db.payments.toArray(),
          db.returns.toArray(),
        ]);
        const localShopByRemoteId = new Map(
          localShops
            .filter((shop: any) => shop.remoteId)
            .map((shop: any) => [String(shop.id), String(shop.remoteId)])
        );
        const addLocalAmount = (shopId: unknown, amount: number) => {
          const remoteShopId = localShopByRemoteId.get(String(shopId)) || String(shopId);
          const current = balances.get(remoteShopId) || { amount: 0 };
          balances.set(remoteShopId, {
            ...current,
            amount: current.amount + amount,
          });
        };
        for (const sale of localSales.filter((row: any) => row.synced === false && !row.voided_at && !row.voidedAt)) {
          addLocalAmount(sale.shopId, Number((sale as any).total_amount ?? Number(sale.unit_price || 0) * Number(sale.quantity || 0)));
        }
        for (const payment of localPayments.filter((row: any) => row.synced === false && !row.voided_at && !row.voidedAt)) {
          addLocalAmount(payment.shopId, -Number(payment.amount || 0));
        }
        for (const returned of localReturns.filter((row: any) => row.synced === false && !row.voided_at && !row.voidedAt)) {
          addLocalAmount(returned.shopId, -Number((returned as any).total_loss ?? Number(returned.unit_price || 0) * Number(returned.quantity || 0)));
        }

        const result: ShopDebt[] = (cloudShops || [])
          .filter((shop: any) => shop.is_active === true)
          .map((shop: any) => {
          const localShop = localByRemoteId.get(String(shop.id));
          const balance = balances.get(String(shop.id));
          return {
            shopId: String(shop.id),
            localShopId: localShop?.id,
            shopName: shop.name,
            ownerName: shop.owner_name,
            address: shop.address,
            outstandingAmount: Math.max(0, balance?.amount || 0),
            lastTransactionAt: balance?.lastTransactionAt,
          };
        });

        setDebts(result.sort((a, b) => b.outstandingAmount - a.outstandingAmount));
        return;
      }

      const [shops, sales, payments, returns] = await Promise.all([
        db.shops.toArray(),
        db.sales.toArray(),
        db.payments.toArray(),
        db.returns.toArray(),
      ]);

      // Build balance map with clean Number() parsing to prevent string concatenation
      const balanceMap: Record<number, number> = {};

      for (const sale of sales) {
        const shopKey = Number(sale.shopId);
        balanceMap[shopKey] = Number(balanceMap[shopKey] || 0) +
          Number(sale.unit_price) * Number(sale.quantity);
      }
      for (const payment of payments) {
        const shopKey = Number(payment.shopId);
        balanceMap[shopKey] = Number(balanceMap[shopKey] || 0) - Number(payment.amount);
      }
      for (const returned of returns) {
        const shopKey = Number(returned.shopId);
        balanceMap[shopKey] = Number(balanceMap[shopKey] || 0) -
          Number(returned.quantity) * Number(returned.unit_price);
      }

      // Sync queue may still have pending items that were rejected by credit limit checks.
      // Cross-reference: if a payment record has synced===false AND its localId is still
      // in the syncQueue, do NOT include it in the balance (it was rejected server-side).
      // After sync failure, the sync engine now cleans up rejected records, but during
      // the window before cleanup, we exclude them here as a safety net.
      const pendingQueue = await db.syncQueue.where("tableName").equals("payments").toArray();
      const pendingPaymentLocalIds = new Set(
        pendingQueue.filter(q => q.operation === "insert").map(q => String(q.payload?.localId ?? q.payload?.id))
      );
      for (const payment of payments) {
        if (!payment.synced && pendingPaymentLocalIds.has(String(payment.localId ?? payment.id))) {
          // This payment is still pending sync (may be rejected by credit limit).
          // Exclude it from the balance to avoid showing inflated debt.
          const shopKey = Number(payment.shopId);
          balanceMap[shopKey] = Number(balanceMap[shopKey] || 0) + Number(payment.amount);
        }
      }

      const result: ShopDebt[] = shops.map((shop: any) => ({
        shopId: shop.remoteId ? String(shop.remoteId) : String(shop.id),
        localShopId: shop.id,
        shopName: shop.name,
        ownerName: shop.owner_name,
        address: shop.address,
        outstandingAmount: Math.max(0, Number(balanceMap[shop.id!] || 0)),
      }));

      setDebts(result.sort((a, b) => b.outstandingAmount - a.outstandingAmount));
    } catch (err) {
      console.error("loadDebts error", err);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleRecordPayment() {
    if (!collectingShop) return;
    const amount = parseFloat(collectAmount);
    if (!amount || amount <= 0) {
      alert("Enter a valid amount.");
      return;
    }

    // Validate: collection cannot exceed the actual outstanding amount
    if (amount > collectingShop.outstandingAmount + 0.01) {
      alert(
        `Overpayment error: This shop only owes ${currency} ${collectingShop.outstandingAmount.toFixed(2)}, but you entered ${currency} ${amount.toFixed(2)}.\n\n` +
        `Maximum collectable: ${currency} ${collectingShop.outstandingAmount.toFixed(2)}`
      );
      return;
    }

    if (savingRef.current) return;
    savingRef.current = true;
    setIsSaving(true);

    try {
      const timestamp = new Date().toISOString();
      const notes =
        collectNote.trim() ||
        `Debt collected by driver — ${new Date().toLocaleDateString("en-US", {
          day: "numeric",
          month: "short",
          year: "numeric",
        })}`;

      let localShopId = collectingShop.localShopId;
      if (!localShopId) {
        const shop = await db.shops
          .filter(
            (s: any) =>
              s.remoteId === collectingShop.shopId ||
              String(s.id) === collectingShop.shopId
          )
          .first();
        localShopId = shop?.id;
      }

      const remoteSessionId = sessionControl?.id || localSession?.remoteId;
      if (localShopId == null || sessionId == null || !remoteSessionId) {
        alert(
          "No active synced route session is available. " +
            "Return to the dashboard while online before recording this payment."
        );
        return;
      }

      if (isOnline && sessionControl?.status !== "active") {
        alert("Route is not active. Payments are disabled until the route is active.");
        return;
      }

      {
        const operationId = crypto.randomUUID();
        const paymentData = {
          sessionId,
          shopId: localShopId,
          amount,
          payment_type: "outstanding" as const,
          notes,
          paid_at: timestamp,
          synced: false,
          localId: operationId,
        };
        const localDbId = await db.payments.add(paymentData as any);
        await queueOperation("payments", "insert", {
          ...paymentData,
          session_id: remoteSessionId,
          localDbId,
        });
      }

      const newBalance = Math.max(
        0,
        collectingShop.outstandingAmount - amount
      );
      setDebts((prev) =>
        prev.map((d) =>
          d.shopId === collectingShop.shopId
            ? { ...d, outstandingAmount: newBalance }
            : d
        )
      );

      closeSheet();
      alert(
        `✓ ${currency} ${amount.toFixed(2)} recorded for ${collectingShop.shopName}.
` +
          (newBalance > 0
            ? `Remaining balance: ${currency} ${newBalance.toFixed(2)}`
            : "Account is now cleared!")
      );
    } catch (err) {
      console.error("handleRecordPayment error", err);
      alert("Failed to save payment. Please try again.");
    } finally {
      setIsSaving(false);
      savingRef.current = false;
    }
  }

  function openSheet(shop: ShopDebt) {
    if (sessionChecked && sessionControl && sessionControl.status !== "active" && isOnline) {
      alert(
        sessionControl.status === "paused" ? "Route is paused. Please wait for admin to resume." :
        sessionControl.status === "completed" ? "Route has ended for today." :
        "Route not started. Contact admin."
      );
      return;
    }
    setCollectingShop(shop);
    setCollectAmount(shop.outstandingAmount > 0 ? shop.outstandingAmount.toFixed(2) : "");
    setCollectNote("");
    setShowKeypad(false);
  }

  function closeSheet() {
    setCollectingShop(null);
    setCollectAmount("");
    setCollectNote("");
    setShowKeypad(false);
  }

  const visibleDebts =
    tab === "owed" ? debts.filter((d) => d.outstandingAmount > 0) : debts;

  const totalOutstanding = debts.reduce((s, d) => s + d.outstandingAmount, 0);
  const shopsWithDebt = debts.filter((d) => d.outstandingAmount > 0).length;

  const enteredAmount = parseFloat(collectAmount) || 0;
  const remainingAfterPayment = collectingShop
    ? Math.max(0, collectingShop.outstandingAmount - enteredAmount)
    : 0;
  const isFullSettlement =
    collectingShop != null && remainingAfterPayment === 0 && enteredAmount > 0;

  return (
    <div className="min-h-screen bg-slate-50 pb-28">
      <div className="bg-white border-b border-slate-200 px-4 pt-10 pb-5 sticky top-0 z-10 shadow-sm">
        <div className="flex items-center gap-3 mb-1">
          <button
            onClick={() => navigate(-1)}
            className="h-9 w-9 flex items-center justify-center rounded-full bg-slate-100 text-slate-700"
          >
            ←
          </button>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Outstanding</h1>
          {!isOnline && (
            <span className="ml-auto rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-700">Offline</span>
          )}
        </div>

        <div className="mt-3 flex gap-3">
          <div className="flex-1 rounded-2xl bg-rose-50 border border-rose-100 px-4 py-3">
            <p className="text-xs text-rose-500 font-medium">Total Owed</p>
            <p className="text-xl font-bold text-rose-700 mt-0.5">{currency} {totalOutstanding.toFixed(2)}</p>
          </div>
          <div className="flex-1 rounded-2xl bg-slate-100 border border-slate-200 px-4 py-3">
            <p className="text-xs text-slate-500 font-medium">Shops</p>
            <p className="text-xl font-bold text-slate-900 mt-0.5">{shopsWithDebt} <span className="text-sm font-normal text-slate-400">with debt</span></p>
          </div>
        </div>

        <div className="mt-4 flex gap-2">
          {(["owed", "all"] as const).map((t) => {
            const count = t === "owed" ? shopsWithDebt : debts.length;
            return (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`flex-1 rounded-3xl py-2.5 text-sm font-semibold capitalize border transition-colors ${
                  tab === t
                    ? "bg-slate-900 text-white border-slate-900"
                    : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                }`}
              >
                {t === "owed" ? "With Debt" : "All Shops"}
                <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-bold ${
                  tab === t ? "bg-white text-slate-900" : "bg-slate-100 text-slate-600"
                }`}>{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="px-4 py-4 space-y-3">
        {isLoading ? (
          <div className="rounded-[28px] border border-slate-200 bg-white p-10 text-center text-sm text-slate-400">Loading balances…</div>
        ) : visibleDebts.length === 0 ? (
          <div className="rounded-[28px] border border-dashed border-slate-300 bg-white p-10 text-center">
            <p className="text-2xl mb-2">🎉</p>
            <p className="text-sm font-semibold text-slate-700">All clear — no outstanding debts</p>
            <p className="text-xs text-slate-400 mt-1">All accounts are settled up.</p>
          </div>
        ) : (
          visibleDebts.map((shop) => {
            const hasDebt = shop.outstandingAmount > 0;
            return (
              <div key={shop.shopId} className={`rounded-[28px] border p-4 bg-white shadow-sm ${hasDebt ? "border-rose-100" : "border-slate-200"}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={`inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-xs font-bold ${hasDebt ? "bg-rose-100 text-rose-700" : "bg-slate-900 text-white"}`}>
                        {shop.shopName.charAt(0) || "S"}
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 truncate">{shop.shopName}</p>
                        {shop.address && <p className="text-xs text-slate-500 truncate">{shop.address}</p>}
                      </div>
                    </div>
                    {shop.ownerName && <p className="text-xs text-slate-500 mt-2">Owner: {shop.ownerName}</p>}
                    {shop.lastTransactionAt && <p className="text-xs text-slate-400 mt-1">Last activity: {new Date(shop.lastTransactionAt).toLocaleDateString()}</p>}
                  </div>

                  <div className="flex flex-col items-end gap-2 flex-shrink-0">
                    <div className="text-right">
                      <p className="text-xs text-slate-400">Outstanding</p>
                      <p className="text-lg font-bold text-rose-700">{currency} {shop.outstandingAmount.toFixed(2)}</p>
                    </div>
                    {hasDebt && (
                      <button onClick={() => openSheet(shop)} className="px-3 py-2 rounded-2xl bg-rose-50 text-rose-700 text-sm font-semibold border border-rose-100">Collect</button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="px-4">
        <button onClick={loadDebts} disabled={isLoading} className="w-full rounded-3xl border border-slate-300 bg-white py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">{isLoading ? "Refreshing…" : "↻  Refresh Balances"}</button>
      </div>

      {/* Session blocked banner */}
      {sessionChecked && sessionControl && sessionControl.status !== "active" && isOnline && (
        <div className="px-4 mb-2">
          <div className="rounded-2xl px-4 py-3 text-sm font-medium bg-yellow-50 border border-yellow-200 text-yellow-800">
            ⏸ Route is {sessionControl.status === "paused" ? "paused" : sessionControl.status === "completed" ? "ended" : "not started"} — 
            you cannot record collections until the route is active.
          </div>
        </div>
      )}

      {sessionChecked && sessionError && isOnline && (
        <div className="px-4 mb-2">
          <div className="rounded-2xl px-4 py-3 text-sm font-medium bg-red-50 border border-red-200 text-red-700">
            Unable to load today's route: {sessionError}
          </div>
        </div>
      )}

      {collectingShop && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/40">
          <div className="rounded-t-[32px] bg-white px-5 pt-5 pb-8 shadow-2xl">
            <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-slate-200" />
            <div className="mb-5 flex items-start justify-between">
              <div>
                <p className="text-xs uppercase tracking-widest text-slate-400 font-semibold">Recording payment for</p>
                <p className="mt-1 text-lg font-bold text-slate-900">{collectingShop.shopName}</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-slate-400">Total owed</p>
                <p className="text-lg font-bold text-rose-700">{currency} {collectingShop.outstandingAmount.toFixed(2)}</p>
              </div>
            </div>

            <div className={`mb-3 rounded-[24px] border-2 px-5 py-4 flex items-center justify-between ${isFullSettlement ? "border-emerald-400 bg-emerald-50" : enteredAmount > 0 ? "border-slate-300 bg-slate-50" : "border-slate-200 bg-white"}`}>
              <div>
                <p className="text-xs text-slate-500 font-medium">Amount Collected</p>
                <p className="text-3xl font-bold text-slate-900 mt-0.5">{currency} <span className={enteredAmount > 0 ? "text-slate-900" : "text-slate-300"}>{collectAmount || "0.00"}</span></p>
              </div>
              {isFullSettlement && (
                <span className="rounded-full bg-emerald-100 px-3 py-1.5 text-xs font-bold text-emerald-700">Full Settlement ✓</span>
              )}
            </div>

            {enteredAmount > 0 && !isFullSettlement && (
              <div className="mb-3 rounded-2xl bg-rose-50 border border-rose-100 px-4 py-3 flex items-center justify-between">
                <p className="text-sm text-rose-700 font-medium">Remaining after this</p>
                <p className="text-sm font-bold text-rose-700">{currency} {remainingAfterPayment.toFixed(2)}</p>
              </div>
            )}

            <div className="mb-3 flex gap-2">
              <button onClick={() => setCollectAmount(collectingShop.outstandingAmount.toFixed(2))} className="flex-1 rounded-2xl border border-slate-300 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Full {currency} {collectingShop.outstandingAmount.toFixed(2)}</button>
              {collectingShop.outstandingAmount > 500 && (
                <button onClick={() => setCollectAmount(Math.floor(collectingShop.outstandingAmount / 2).toFixed(2))} className="flex-1 rounded-2xl border border-slate-300 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Half</button>
              )}
              <button onClick={() => setShowKeypad((v) => !v)} className="flex-1 rounded-2xl bg-slate-900 py-2.5 text-xs font-semibold text-white">{showKeypad ? "Hide Pad" : "Keypad"}</button>
            </div>

            {showKeypad && (
              <div className="mb-3 grid grid-cols-3 gap-2">
                {[1,2,3,4,5,6,7,8,9].map((n) => (
                  <button key={n} onClick={() => setCollectAmount((s) => { const raw = s.replace(".", "") + n; return raw.replace(/^0+/, "") || "0"; })} className="h-14 rounded-2xl bg-slate-100 text-slate-900 text-xl font-bold hover:bg-slate-200 active:bg-slate-300">{n}</button>
                ))}
                <button onClick={() => setCollectAmount((s) => s.slice(0, -1) || "")} className="h-14 rounded-2xl bg-rose-100 text-rose-700 text-xl font-bold hover:bg-rose-200">⌫</button>
                <button onClick={() => setCollectAmount((s) => { const raw = s.replace(".", "") + "0"; return raw.replace(/^0+/, "") || "0"; })} className="h-14 rounded-2xl bg-slate-100 text-slate-900 text-xl font-bold hover:bg-slate-200">0</button>
                <button onClick={() => setShowKeypad(false)} className="h-14 rounded-2xl bg-emerald-600 text-white text-xl font-bold hover:bg-emerald-700">✓</button>
              </div>
            )}

            <input type="text" placeholder="Note (optional)" value={collectNote} onChange={(e) => setCollectNote(e.target.value)} className="w-full mb-4 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 outline-none focus:border-slate-400" />

            <div className="flex gap-3">
              <button onClick={closeSheet} className="flex-1 h-14 rounded-2xl border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50">Cancel</button>
              <button onClick={handleRecordPayment} disabled={isSaving || enteredAmount <= 0} className={`flex-1 h-14 rounded-2xl font-bold text-white disabled:opacity-50 ${isFullSettlement ? "bg-emerald-600 hover:bg-emerald-700" : "bg-slate-900 hover:bg-slate-800"}`}>{isSaving ? "Saving…" : isFullSettlement ? "Settle in Full" : "Record Payment"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
