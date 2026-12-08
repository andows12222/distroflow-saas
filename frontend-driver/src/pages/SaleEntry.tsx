import { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import db from "../db/localDb";
import { queueOperation, downloadMasterData, removePendingOperation, processSyncQueue } from "../sync/syncEngine";
import { calcOutstanding } from "../logic/businessLogic";
import { supabase } from "../db/supabase";
import { getColomboBusinessDate } from "../utils/businessDate";
import { derivePaymentState } from "../logic/paymentMath";
import { useAuthStore } from "../store/useStore";

export default function SaleEntry() {
  const currency = useAuthStore((s) => s.organization?.currency || "USD");
  const { state } = useLocation();
  const navigate = useNavigate();
  const shop = state?.shop;
  const sessionId = state?.sessionId;
  const remoteSessionId = state?.remoteSessionId;
  const [resolvedRemoteSessionId, setResolvedRemoteSessionId] = useState<string | null>(remoteSessionId || null);
  // The dashboard is the source of intent: "Serve" starts a new entry while
  // "Edit" explicitly edits today's existing entry.  Do not infer edit mode
  // merely because this shop has historical rows in the current session.
  const requestedEditMode = state?.editMode === true;

  const [products, setProducts] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [salesQuantities, setSalesQuantities] = useState<Record<number, number>>({});
  const [returnQuantities, setReturnQuantities] = useState<Record<number, number>>({});
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentType, setPaymentType] = useState<"full" | "partial" | "outstanding">("full");
  const [existingOutstanding, setExistingOutstanding] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [showKeypad, setShowKeypad] = useState(false);
  const [showConfirmReceipt, setShowConfirmReceipt] = useState(false);

  const [existingSales, setExistingSales] = useState<any[]>([]);
  const [existingPayments, setExistingPayments] = useState<any[]>([]);
  const [existingReturns, setExistingReturns] = useState<any[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [editMode, setEditMode] = useState(requestedEditMode);
  const [truckLoadMap, setTruckLoadMap] = useState<Record<number, { loaded: number; soldSoFar: number; returnedSoFar: number }>>({});
  const [truckLoadReady, setTruckLoadReady] = useState(false);
  const [showDuplicateWarning, setShowDuplicateWarning] = useState(false);
  const [duplicateProceed, setDuplicateProceed] = useState(false);
  const [showCashVarianceModal, setShowCashVarianceModal] = useState(false);
  const [shopNotes, setShopNotes] = useState("");
  const [showNotes, setShowNotes] = useState(false);
  const [lastOrder, setLastOrder] = useState<Record<number, number> | null>(null);
  const [lastOrderDate, setLastOrderDate] = useState("");
  const [showLastOrder, setShowLastOrder] = useState(false);
  const [last3Visits, setLast3Visits] = useState<any[]>([]);
  const [showHistoryPanel, setShowHistoryPanel] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [savedNetBill, setSavedNetBill] = useState(0);
  const [savedPaidNow, setSavedPaidNow] = useState(0);
  const [savedItems, setSavedItems] = useState("");
  const [showWhatsAppButton, setShowWhatsAppButton] = useState(false);
  const [shopPhone, setShopPhone] = useState("");

  useEffect(() => {
    setResolvedRemoteSessionId(remoteSessionId || null);
    loadData();
  }, [shop?.id, remoteSessionId]);

  async function loadData() {
    try {
      if (navigator.onLine) {
        await downloadMasterData(remoteSessionId);
      }

      // Sync categories from Supabase if online
      if (navigator.onLine) {
        try {
          const { data: remoteCats } = await supabase
            .from("product_categories")
            .select("*")
            .eq("is_active", true)
            .order("sort_order");
          if (remoteCats && remoteCats.length > 0) {
            await db.table("categories").clear().catch(() => {});
            await db.table("categories").bulkPut(remoteCats).catch(() => {});
          }
        } catch {
          // categories table may not exist in Dexie schema yet
        }

        // Also re-sync products with category_id
        const { data: remoteProds } = await supabase
          .from("products")
          .select("*")
          .eq("is_active", true);
        if (remoteProds && remoteProds.length > 0) {
          const cachedProducts = await db.products.toArray();
          const cachedIdByRemoteId = new Map(
            cachedProducts
              .filter((p) => p.remoteId)
              .map((p) => [String(p.remoteId), p.id])
          );
          await db.products.clear();
          await db.products.bulkPut(
            remoteProds.map((p) => ({
              ...p,
              id: cachedIdByRemoteId.get(String(p.id)),
              remoteId: p.id,
            }))
          );
        }
      }

      const allProds = await db.products.toArray();
      const prods = allProds.filter(
        (p) => p.is_active === true && Number(p.price_per_unit) > 0
      );

      setProducts(prods);

      // Load categories
      let cats: any[] = [];
      try {
        cats = await db.table("categories").toArray();
      } catch {
        // categories table may not exist in older Dexie schema yet
      }
      setCategories(cats);

      // Load truck loads for today
      if (shop?.id) {
        try {
          const today = getColomboBusinessDate();
          let activeRemoteSessionId = remoteSessionId || null;

          // The dashboard route state can outlive a resumed/replaced session.
          // On an online sale screen, resolve the driver's current active route
          // directly so truck-load lookup and financial writes use one identity.
          if (navigator.onLine) {
            const { data: { user }, error: authError } = await supabase.auth.getUser();
            if (authError) throw authError;
            if (!user) throw new Error("Your driver session has expired. Sign in again to load today's truck stock.");

            const { data: activeSession, error: activeSessionError } = await supabase
              .from("route_sessions")
              .select("id, status")
              .eq("driver_id", user.id)
              .eq("session_date", today)
              .eq("status", "active")
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            if (activeSessionError) throw activeSessionError;
            if (activeSession?.id) {
              activeRemoteSessionId = String(activeSession.id);
            } else {
              activeRemoteSessionId = null;
            }
            setResolvedRemoteSessionId(activeRemoteSessionId);
          }

          let loads = await db.truckLoads
            .filter((tl) =>
              tl.session_date === today &&
              (!activeRemoteSessionId || !tl.session_id || String(tl.session_id) === String(activeRemoteSessionId))
            )
            .toArray();

          // Dexie is only a cache. If the cache was created before the route
          // load was entered, or a previous session snapshot was retained,
          // fetch the authoritative load directly before applying the stock
          // guard. Never turn a valid cloud load into "no stock" locally.
          if (navigator.onLine && activeRemoteSessionId) {
            const { data: remoteLoads, error: remoteLoadError } = await supabase
              .from("truck_loads")
              .select("*")
              .eq("session_id", activeRemoteSessionId)
              .eq("session_date", today);
            if (remoteLoadError) throw remoteLoadError;
            if (remoteLoads) {
              loads = remoteLoads as any[];
              await db.transaction("rw", db.truckLoads, async () => {
                const cached = await db.truckLoads
                  .filter((tl) => tl.session_date === today)
                  .toArray();
                await db.truckLoads.bulkDelete(cached.map((tl) => tl.id!).filter(Number.isFinite));
                if (remoteLoads.length) {
                  await db.truckLoads.bulkAdd(remoteLoads.map((tl: any) => ({ ...tl, id: undefined, remoteId: tl.id })));
                }
              });
            }
          }
          const allSalesToday = sessionId ? await db.sales.filter(s => s.sessionId === sessionId).toArray() : [];
          const allReturnsToday = sessionId ? await db.returns.filter(r => r.sessionId === sessionId).toArray() : [];
          // Re-key the local truck-load map by the *local* product id (Bug 1).
          // downloadMasterData() stores truck loads using the *remote* (UUID)
          // product_id, but the sale/truck-load UI looks up stock by the local
          // numeric Dexie product id. Keying by the remote UUID silently disabled
          // the client-side truck-load stock guard, letting drivers queue sales
          // beyond their loaded stock (which the cloud guard_sale_stock() then
          // rejects). Re-map to local ids so the on-device stock fence uses the
          // same product-id domain as the products selected on the sale screen.

          const correctedLoadMap: Record<
            number,
            { loaded: number; soldSoFar: number; returnedSoFar: number }
          > = {};
          const loadsByLocalProduct = new Map<number, any>();
          for (const tl of loads) {
            // Use the freshly loaded `prods` array here. `setProducts(prods)`
            // above is asynchronous, so the React `products` state can still
            // be empty during this first load. Using that stale state silently
            // disabled the client-side stock fence until the screen was
            // reopened, allowing an offline sale that the server later had to
            // reject.
            const lp = prods.find((p) =>
              [p.remoteId, p.id].some(
                (candidate) => candidate != null && String(candidate) === String(tl.product_id)
              )
            );
            if (lp && lp.id != null) {
              loadsByLocalProduct.set(Number(lp.id), tl);
            }
          }
          for (const [localProductId, tl] of loadsByLocalProduct.entries()) {
            correctedLoadMap[localProductId] = {
              loaded: Number(tl.quantity_loaded) || 0,
              soldSoFar: allSalesToday.filter(s => Number(s.productId) === Number(localProductId)).reduce((sum, s) => sum + Number(s.quantity),  0),
              // Only saleable customer returns go back into the van's usable
              // stock. Spoiled/discarded returns remain consumed.
              returnedSoFar: allReturnsToday
                .filter(r => Number(r.productId) === Number(localProductId) && r.reason === "returned")
                .reduce((sum, r) => sum + Number(r.quantity || 0), 0),
            };
          }
          setTruckLoadMap(correctedLoadMap);
          setTruckLoadReady(true);
        } catch (e) {
          setTruckLoadReady(false);
          console.warn("Failed to load truck loads:", e);
        }
      }

      if (sessionId && shop?.id) {
        const [sales, payments, returns] = await Promise.all([
          db.sales.filter(s => s.sessionId === sessionId && s.shopId === shop.id).toArray(),
          db.payments.filter(p => p.sessionId === sessionId && p.shopId === shop.id).toArray(),
          db.returns.filter(r => r.sessionId === sessionId && r.shopId === shop.id).toArray(),
        ]);
        // Standalone debt collections belong to the shop ledger, not to the
        // sale being edited. Including them here makes an older collection
        // appear as the sale's payment and adds it back to the debt preview.
        const salePayments = payments.filter((payment) => payment.payment_type !== "outstanding");
        setExistingSales(sales);
        setExistingPayments(salePayments);
        setExistingReturns(returns);

        if (requestedEditMode && sales.length > 0) {
          setEditMode(true);
          const qMap: Record<number, number> = {};
          sales.forEach(s => { qMap[s.productId] = (qMap[s.productId] || 0) + s.quantity; });
          setSalesQuantities(qMap);
        }
        if (requestedEditMode && salePayments.length > 0) {
          const lastPayment = salePayments[salePayments.length - 1];
          setPaymentAmount(lastPayment.amount.toString());
          setPaymentType(lastPayment.payment_type || "full");
        }
        if (requestedEditMode && returns.length > 0) {
          const rMap: Record<number, number> = {};
          returns.forEach(r => { rMap[r.productId] = (rMap[r.productId] || 0) + r.quantity; });
          setReturnQuantities(rMap);
        }

        const currentEntrySold = sales.reduce((sum, s) => sum + Number(s.quantity || 0) * Number(s.unit_price || 0), 0);
        const currentEntryPaid = salePayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
        let outstanding = await calcOutstanding(shop.id, true);

        // Online, use the same authoritative balance that includes admin
        // settlements. Dexie has no outstanding_settlements table, so its
        // local-only result can incorrectly show debt after admin collection.
        if (navigator.onLine) {
          try {
            let remoteShopId = shop.remoteId;
            const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

            // Navigation state can contain the local Dexie shop without its
            // remoteId. Resolve the cloud shop before falling back to local
            // debt so admin settlements are never omitted online.
            if (!remoteShopId && typeof shop.id === "string" && uuidPattern.test(shop.id)) {
              remoteShopId = shop.id;
            }
            if (!remoteShopId) {
              const { data: remoteShops } = await supabase
                .from("shops")
                .select("id,name,address")
                .eq("name", shop.name)
                .limit(10);
              const normalizedAddress = String(shop.address || "").trim().toLowerCase();
              const remoteShop = (remoteShops || []).find((candidate: any) =>
                String(candidate.address || "").trim().toLowerCase() === normalizedAddress
              ) || (remoteShops || [])[0];
              remoteShopId = remoteShop?.id;
            }

            const { data: balances, error: balanceError } = await supabase.rpc("driver_outstanding_balances");
            if (!balanceError && balances) {
              const remoteBalance = (balances as any[]).find(
                (row: any) => String(row.shop_id) === String(remoteShopId)
              );
              if (remoteShopId) {
                // A resolved shop with no RPC row has no canonical balance;
                // do not resurrect stale Dexie debt in that case.
                outstanding = remoteBalance
                  ? Number(remoteBalance.outstanding_amount || 0)
                  : 0;
                const hasSyncedCurrentEntry = [...sales, ...payments, ...returns]
                  .some((record: any) => record.synced || record.remoteId);
                if (requestedEditMode && hasSyncedCurrentEntry) {
                  // Keep a negative baseline in edit mode: it represents a
                  // credit from previous collections against this entry. The
                  // payment preview applies the edited bill to that baseline
                  // and clamps only the final profile debt to zero.
                  outstanding = outstanding - currentEntrySold + currentEntryPaid;
                }
              }
            }
          } catch (error) {
            console.warn("Authoritative shop balance unavailable; using local balance", error);
          }
        }

        setExistingOutstanding(outstanding);
      } else if (shop?.id) {
        const outstanding = await calcOutstanding(shop.id, true);
        setExistingOutstanding(outstanding);
      }
    } catch (err) {
      console.error("Failed to load data:", err);
    }
  }

  async function handleDeleteRecord(type: "sale" | "payment" | "return", localId: number) {
    if (!confirm(`Delete this ${type} record? This cannot be undone.`)) return;
    try {
      const table = type === "sale" ? db.sales : type === "payment" ? db.payments : db.returns;
      const record: any = await table.get(localId);
      if (record?.synced || record?.remoteId) {
        alert("This record has already synced. Use the admin correction flow instead of deleting it locally.");
        return;
      }
      if (type === "sale") {
        await db.sales.delete(localId);
        setExistingSales(prev => prev.filter(s => s.id !== localId));
      } else if (type === "payment") {
        await db.payments.delete(localId);
        setExistingPayments(prev => prev.filter(p => p.id !== localId));
      } else {
        await db.returns.delete(localId);
        setExistingReturns(prev => prev.filter(r => r.id !== localId));
      }
      alert(`${type} deleted. Will sync correction when online.`);
      await loadData();
    } catch (err) {
      console.error("Delete failed:", err);
      alert("Failed to delete. Try again.");
    }
  }

  const getAvailableStock = (product: any) => {
    const tl = truckLoadMap[product.id!];
    if (tl) {
      const available = tl.loaded - tl.soldSoFar + tl.returnedSoFar;
      return Math.max(0, available);
    }
    // Truck-load stock is authoritative for driver deliveries. A generic
    // product stock field must never bypass the route load fence.
    return null;
  };

  const formatCurrency = (value: number) => `${currency} ${value.toFixed(2)}`;

  const totalSale = products.reduce((sum, p) =>
    Number(sum) + Number(salesQuantities[p.id!] || 0) * Number(p.price_per_unit), 0);
  const totalReturns = products.reduce((sum, p) =>
    Number(sum) + Number(returnQuantities[p.id!] || 0) * Number(p.price_per_unit), 0);
  const netBill = Math.max(0, Number(totalSale) - Number(totalReturns));

  const paymentState = derivePaymentState(
    paymentType,
    netBill,
    Number(parseFloat(paymentAmount)) || 0,
    existingOutstanding
  );
  const paidNow = paymentState.paymentAmount;
  const debtCreated = paymentState.resultingDebt;
  const newProfileDebt = paymentState.resultingProfileDebt;
  const submittingRef = useRef(false);

  function prepareSubmit() {
    if (submittingRef.current) return;
    const enteredQuantities = products.map((product) => Number(salesQuantities[product.id!] || 0));
    const invalidQuantity = enteredQuantities.find((qty) => !Number.isFinite(qty) || qty < 0 || !Number.isInteger(qty));
    if (invalidQuantity !== undefined) {
      alert("Delivery quantities must be whole numbers greater than or equal to zero.");
      return;
    }

    if (totalSale <= 0 && totalReturns <= 0) {
      alert("Add at least one product delivery or return before saving this entry.");
      return;
    }

    const rawPayment = paymentAmount.trim();
    if (rawPayment && (!Number.isFinite(Number(rawPayment)) || Number(rawPayment) < 0)) {
      alert("Enter a valid non-negative payment amount.");
      return;
    }

    // --- STOCK CHECK: enforce truck load limits ---
    for (const product of products) {
      const qty = salesQuantities[product.id!] || 0;
      if (qty <= 0) continue;
      const tl = truckLoadMap[product.id!];
      if (!truckLoadReady || !tl) {
        alert(`No truck stock is loaded for ${product.name}. Delivery blocked until the route load is available.`);
        return;
      }

      const existingSaleQty = editMode
        ? existingSales
            .filter((sale) => Number(sale.productId) === Number(product.id))
            .reduce((sum, sale) => sum + Number(sale.quantity || 0), 0)
        : 0;
      const existingReturnQty = editMode
        ? existingReturns
            .filter((ret) => Number(ret.productId) === Number(product.id) && ret.reason === "returned")
            .reduce((sum, ret) => sum + Number(ret.quantity || 0), 0)
        : 0;
      const soldBeforeThisEntry = Math.max(0, tl.soldSoFar - existingSaleQty);
      const returnedBeforeThisEntry = Math.max(0, tl.returnedSoFar - existingReturnQty);
      const available = Math.max(0, tl.loaded - soldBeforeThisEntry + returnedBeforeThisEntry);
      if (qty > available) {
        alert(
          `Delivery blocked for ${product.name}. Requested ${qty} unit${qty === 1 ? "" : "s"}, ` +
          `but only ${available} unit${available === 1 ? "" : "s"} remain in the truck load.`
        );
        return;
      }
    }
    
    // --- DUPLICATE CHECK: warn if shop already served today ---
    if (!duplicateProceed && existingSales.length > 0 && !editMode) {
      setShowDuplicateWarning(true);
      return;
    }
    
    setShowConfirmReceipt(true);
  }

  async function handleSubmit() {
    if (!shop || !sessionId) {
      alert("Missing shop or session.");
      return;
    }
    if (!resolvedRemoteSessionId) {
      alert("No synced route session is available. Return to the dashboard while online before recording sales.");
      return;
    }
    if (totalSale <= 0 && totalReturns <= 0) {
      alert("Add at least one product delivery or return before saving this entry.");
      return;
    }
    if (submittingRef.current) return;
    submittingRef.current = true;
    setIsLoading(true);
    try {
      const localSession = await db.sessions.get(Number(sessionId));
      if (!localSession || localSession.status !== "active") {
        throw new Error("This route session is not active. Return to the dashboard and refresh before recording this entry.");
      }

      const numericPayment = paymentAmount.trim() === "" ? 0 : Number(paymentAmount);
      if (!Number.isFinite(numericPayment) || numericPayment < 0) {
        throw new Error("Payment must be a valid non-negative number.");
      }

      if (navigator.onLine) {
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError) throw authError;
        if (!user || !resolvedRemoteSessionId) {
          throw new Error("No authenticated active route session is available.");
        }

        const { data: remoteSession, error: sessionError } = await supabase
          .from("route_sessions")
          .select("id, driver_id, session_date, status")
          .eq("id", resolvedRemoteSessionId)
          .eq("driver_id", user.id)
          .eq("session_date", getColomboBusinessDate())
          .maybeSingle();
        if (sessionError) throw sessionError;
        if (!remoteSession || remoteSession.status !== "active") {
          throw new Error("This route session is no longer active. Return to the dashboard for the latest status.");
        }
      }

      // --- Credit limit validation ---
      if (paymentType === "full" && paidNow > 0 && paidNow < netBill - 0.01) {
        throw new Error("Full payment must cover the complete bill. Choose Partial or Credit for an unpaid balance.");
      }
      if (paymentType !== "outstanding" && paidNow > netBill + 0.01) {
        throw new Error("Payment cannot exceed the net bill.");
      }

      // Validate the complete payment decision before writing any optimistic
      // sale/return rows. Otherwise an invalid partial amount could leave the
      // sale queued while the payment is rejected.
      const activePaymentsForEdit = existingPayments.filter((p: any) =>
        p.payment_type !== "outstanding" && !p.voided_at && !p.voidedAt
      );
      const paymentBeingEdited = editMode ? activePaymentsForEdit[activePaymentsForEdit.length - 1] : null;
      const totalExistingPaymentsForShop = activePaymentsForEdit
        .filter((p: any) => !paymentBeingEdited || p.id !== paymentBeingEdited.id)
        .reduce((sum, p) => sum + Number(p.amount || 0), 0);
      const maxCollectable = Math.max(0, netBill - totalExistingPaymentsForShop);
      if (paymentType === "partial" && paidNow > maxCollectable + 0.01) {
        throw new Error(
          `This shop has already paid ${currency} ${totalExistingPaymentsForShop.toFixed(2)}. ` +
          `You can collect at most ${currency} ${maxCollectable.toFixed(2)} more for this bill.`
        );
      }

      const creditLimit = Number(shop.credit_limit) || 0;
      if (creditLimit > 0 && debtCreated > 0) {
        const newTotalDebt = existingOutstanding + debtCreated;
        if (newTotalDebt > creditLimit) {
          throw new Error(
            `Credit limit exceeded: This shop has a credit limit of ${currency} ${creditLimit.toFixed(2)}. ` +
            `Current outstanding is ${currency} ${existingOutstanding.toFixed(2)}, and this transaction would add ${currency} ${debtCreated.toFixed(2)}, ` +
            `bringing the total to ${currency} ${newTotalDebt.toFixed(2)}. ` +
            `Reduce the new debt or collect more payment to stay within the limit.`
          );
        }
      }

      const timestamp = new Date().toISOString();

      let salesSaved = 0, returnsSaved = 0, paymentsSaved = 0;
      const entryId = crypto.randomUUID();
      const writtenLocalIds: string[] = [];

      const writeRecord = async (
        tableName: "sales" | "returns" | "payments",
        table: any,
        existing: any | undefined,
        data: any
      ) => {
        const localId = existing?.localId || crypto.randomUUID();
        writtenLocalIds.push(String(localId));
        const localData = {
          ...(existing || {}),
          ...data,
          localId,
          entryId,
          synced: false,
        };
        const localDbId = existing?.id != null
          ? (await table.update(existing.id, localData), existing.id)
          : await table.add(localData);

        await removePendingOperation(tableName, String(localId));
        // A synced row is edited in place locally, then explicitly re-enters
        // the outbox as an UPDATE. Keep the immutable remote id/local id so
        // the queue can target the existing Supabase row instead of inserting
        // a duplicate sale.
        if (existing?.remoteId || existing?.synced) {
          await queueOperation(tableName, "update", {
            ...localData,
            remoteId: existing?.remoteId,
            session_id: resolvedRemoteSessionId,
            localDbId,
            rollbackData: existing,
          }, true);
        } else {
          await queueOperation(tableName, "insert", {
            ...localData,
            session_id: resolvedRemoteSessionId,
            localDbId,
          }, true);
        }
      };

      const removeEditedRecord = async (
        tableName: "sales" | "returns" | "payments",
        table: any,
        record: any
      ) => {
        await removePendingOperation(tableName, String(record.localId ?? ""));
        if (record.remoteId || record.synced) {
          const voidedRecord = { ...record, voided_at: timestamp, synced: false };
          await table.update(record.id, voidedRecord);
          await queueOperation(tableName, "update", {
            ...voidedRecord,
            entryId,
            remoteId: record.remoteId,
            session_id: resolvedRemoteSessionId,
            localDbId: record.id,
            rollbackData: record,
          }, true);
        } else {
          await table.delete(record.id);
        }
      };

      for (const product of products) {
        const qty = salesQuantities[product.id!] || 0;
        const matches = editMode
          ? existingSales.filter((sale) => Number(sale.productId) === Number(product.id) && !sale.voided_at && !sale.voidedAt)
          : [];
        if (qty > 0) {
          const saleData = {
            sessionId, shopId: shop.id, productId: product.id,
            quantity: qty, unit_price: product.price_per_unit,
            total_amount: Number(product.price_per_unit) * Number(qty),
            sold_at: matches[0]?.sold_at || timestamp,
          };
          await writeRecord("sales", db.sales, matches[0], saleData);
          salesSaved++;
        }
        for (const duplicate of matches.slice(qty > 0 ? 1 : 0)) {
          await removeEditedRecord("sales", db.sales, duplicate);
        }
      }

      for (const product of products) {
        const qty = returnQuantities[product.id!] || 0;
        const matches = editMode
          ? existingReturns.filter((ret) => Number(ret.productId) === Number(product.id) && ret.reason === "returned" && !ret.voided_at && !ret.voidedAt)
          : [];
        if (qty > 0) {
          const returnData = {
            sessionId, shopId: shop.id, productId: product.id,
            quantity: qty, unit_price: product.price_per_unit,
            reason: "returned" as const,
            returned_at: matches[0]?.returned_at || timestamp,
          };
          await writeRecord("returns", db.returns, matches[0], returnData);
          returnsSaved++;
        }
        for (const duplicate of matches.slice(qty > 0 ? 1 : 0)) {
          await removeEditedRecord("returns", db.returns, duplicate);
        }
      }

      if (editMode) {
        const paymentToEdit = paymentBeingEdited;
        if (paidNow > 0 && (paymentType === "full" || paymentType === "partial")) {
          const paymentData = {
            sessionId, shopId: shop.id, amount: paidNow,
            payment_type: paymentType,
            notes: paymentType === "partial" ? `Partial   ${currency} ${debtCreated.toFixed(2)} remains as debt` : undefined,
            paid_at: paymentToEdit?.paid_at || timestamp,
          };
          await writeRecord("payments", db.payments, paymentToEdit, paymentData);
          paymentsSaved++;
        } else if (paymentToEdit) {
          await removeEditedRecord("payments", db.payments, paymentToEdit);
        }
      } else if (paymentType === "full" && paidNow > 0) {
        const paymentData = {
          sessionId, shopId: shop.id, amount: paidNow,
          payment_type: "full" as const,
          paid_at: timestamp, synced: false, localId: crypto.randomUUID(), entryId,
        };
        const localDbId = await db.payments.add(paymentData as any);
        await queueOperation("payments", "insert", { ...paymentData, session_id: resolvedRemoteSessionId, localDbId }, true);
        paymentsSaved++;
      } else if (paymentType === "partial" && paidNow > 0) {
        const paymentData = {
          sessionId, shopId: shop.id, amount: paidNow,
          payment_type: "partial" as const,
          notes: `Partial   ${currency} ${debtCreated.toFixed(2)} remains as debt`,
          paid_at: timestamp, synced: false, localId: crypto.randomUUID(), entryId,
        };
        const localDbId = await db.payments.add(paymentData as any);
        await queueOperation("payments", "insert", { ...paymentData, session_id: resolvedRemoteSessionId, localDbId }, true);
        paymentsSaved++;
      } else if (paymentType === "outstanding") {
        // Debt is represented by the unpaid portion of the sale. Do not write
        // a zero-value payment: the database correctly rejects amount <= 0,
        // and queuing one leaves an offline record stuck forever.
      }

      // The queue marker is written after every row so the backend can commit
      // the full sale, payment, and return decision as one credit-limit check.
      await queueOperation("sale_entry_commit", "insert", { entryId }, true);

      // Do not leave the screen while an online save is still only optimistic
      // in Dexie. If the database rejects the sale (for example, exhausted
      // truck stock), the sync engine removes the invalid local insert; wait
      // for that result so the driver sees the real error and no false debt or
      // Collect state is shown.
      if (navigator.onLine) {
        await processSyncQueue();
        const localRecords = await Promise.all([
          db.sales.toArray(), db.returns.toArray(), db.payments.toArray(),
        ]);
        const savedRows = localRecords.flat().filter((row: any) =>
          writtenLocalIds.includes(String(row.localId))
        );
        const pendingForSave = (await db.syncQueue.toArray()).filter((item: any) =>
          item.payload?.entryId === entryId
        );
        const unsyncedRows = savedRows.filter((row: any) => row.synced !== true || !row.remoteId);
        if (pendingForSave.length > 0 || unsyncedRows.length > 0 || savedRows.length < writtenLocalIds.length) {
          throw new Error(
            "This entry was not accepted by the server. Check the truck stock and route status, then try again."
          );
        }
      }

      // Prepare WhatsApp receipt data
      const itemLines = products
        .filter(p => (salesQuantities[p.id!] || 0) > 0)
        .map(p => `${salesQuantities[p.id!]}x ${p.name} @ ${currency} ${p.price_per_unit}`)
        .join('%0A');
      
      setSavedNetBill(netBill);
      setSavedPaidNow(paidNow);
      setSavedItems(itemLines);
      setJustSaved(true);

      if (shop.phone) {
        setShowWhatsAppButton(true);
      }

      navigate(-1);
    } catch (err) {
      console.error("Submit failed:", err);
      const message = err instanceof Error ? err.message : "Unable to save this entry.";
      alert(message);
    } finally {
      setIsLoading(false);
      submittingRef.current = false;
    }
  }

  if (!shop) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <p className="text-slate-500">No shop selected.</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-80">
      <div className="bg-white border-b border-slate-200 px-4 pt-10 pb-4 sticky top-0 z-20 shadow-sm">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(-1)}
            className="h-9 w-9 flex items-center justify-center rounded-full bg-slate-100 text-slate-700"
          >
             
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-slate-900 truncate">{shop.name}</h1>
            {existingOutstanding > 0 && (
              <p className="text-xs text-rose-600 font-semibold">  Current debt: {currency} {existingOutstanding.toFixed(2)}</p>
            )}
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {/*    Shop Notes */}
            {shopNotes && (
              <button
                onClick={() => setShowNotes(!showNotes)}
                className="h-9 w-9 flex items-center justify-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200 text-sm"
                title={showNotes ? "Hide notes" : "Show notes"}
              >  </button>
            )}
            {/*    Purchase History */}
            {last3Visits.length > 0 && (
              <button
                onClick={() => setShowHistoryPanel(!showHistoryPanel)}
                className="h-9 w-9 flex items-center justify-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200 text-sm"
                title="Purchase history"
              >  </button>
            )}
            {editMode && (
              <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-700">Edit</span>
            )}
          </div>
        </div>

        {/*    Shop Notes Panel */}
        {showNotes && shopNotes && (
          <div className="mt-3 rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3">
            <div className="flex items-start gap-2">
              <span className="text-amber-600 text-sm">  </span>
              <div>
                <p className="text-xs font-semibold text-amber-800">Admin Notes</p>
                <p className="text-sm text-amber-900 mt-0.5 whitespace-pre-wrap">{shopNotes}</p>
              </div>
            </div>
          </div>
        )}

        {/*    Purchase History Panel */}
        {showHistoryPanel && last3Visits.length > 0 && (
          <div className="mt-3 rounded-2xl bg-blue-50 border border-blue-200 px-4 py-3 space-y-2">
            <p className="text-xs font-semibold text-blue-800">Previous Visits</p>
            {last3Visits.map((v, i) => (
              <div key={i} className="text-xs text-blue-900 bg-white/80 rounded-xl px-3 py-2">
                <span className="font-semibold">{new Date(v.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                : {v.lines.join(", ")}   <strong>{currency} {v.total.toFixed(2)}</strong>
              </div>
            ))}
          </div>
        )}

        {/*    Repeat Last Order */}
        {!editMode && lastOrder && lastOrderDate && (
          <div className="mt-3">
            <button
              onClick={() => {
                setSalesQuantities({ ...lastOrder });
                setShowLastOrder(true);
              }}
              className="w-full rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm font-semibold text-emerald-700 hover:bg-emerald-100 transition-colors"
            >
                 Repeat Last Order ({new Date(lastOrderDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })})
            </button>
          </div>
        )}
      </div>

      <div className="px-4 py-4 space-y-4">
        {products.length === 0 ? (
          <div className="rounded-[28px] border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-400">No active products. Check your connection.</div>
        ) : (
          (() => {
            // Group products by category
            const grouped = categories.length > 0
              ? categories.map(cat => ({
                  ...cat,
                  products: products.filter(p => p.category_id === cat.id || p.category_id === cat.remoteId),
                })).filter(cat => cat.products.length > 0)
              : [{ id: "uncategorized", name: "", products }];

            return grouped.map(cat => (
              <div key={cat.id}>
                {/* Category header   only show if we have real categories */}
                {categories.length > 0 && (
                  <div className="flex items-center gap-2 px-1 mb-2 mt-4 first:mt-0">
                    <span className="text-sm font-bold text-slate-700">{cat.name}</span>
                    <div className="flex-1 h-px bg-slate-200" />
                  </div>
                )}

                <div className="space-y-3">
                  {cat.products.map((product: any) => {
                    const deliveredQty = salesQuantities[product.id!] || 0;
                    const returnedQty = returnQuantities[product.id!] || 0;
                    const sizeLabel = product.size_kg >= 1
                      ? `${product.size_kg} {unitLabel}`
                      : `${Math.round(product.size_kg * 1000)}g`;

                    return (
                      <div key={product.id} className="rounded-[28px] border border-slate-200 bg-white p-4 shadow-sm">
                        <div className="mb-3">
                          <div className="flex items-center justify-between">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="px-2 py-0.5 bg-slate-100 text-slate-600 text-xs font-bold rounded-lg">
                                  {sizeLabel}
                                </span>
                                <p className="text-base font-bold text-slate-900">{product.name}</p>
                              </div>
                              <p className="text-xs text-slate-500 mt-0.5">{currency} {product.price_per_unit}</p>
                            </div>
                            {deliveredQty > 0 && (
                              <span className="text-xs font-bold text-emerald-600">
                                {currency} {(deliveredQty * product.price_per_unit).toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Deliver row */}
                        <div className="rounded-[24px] bg-slate-900 p-3 mb-2">
                          <div className="flex items-center justify-between text-white">
                            <div>
                              <p className="text-sm">Deliver</p>
                              <p className="text-2xl font-extrabold">{deliveredQty}</p>
                            </div>
                            <div className="flex items-center gap-3">
                              <button
                                onClick={() => setSalesQuantities(q => ({
                                  ...q,
                                  [product.id!]: Math.max(0, (q[product.id!] || 0) - 1)
                                }))}
                                className="w-12 h-12 rounded-lg bg-white/10 text-xl"
                              > </button>
                              <button
                                onClick={() => setSalesQuantities(q => ({
                                  ...q,
                                  [product.id!]: (q[product.id!] || 0) + 1
                                }))}
                                className="w-12 h-12 rounded-lg bg-white/10 text-xl"
                              >+</button>
                            </div>
                          </div>
                        </div>

                        {/* Returns row */}
                        <div className="rounded-[24px] bg-slate-100 p-3 border border-slate-200">
                          <div className="flex items-center justify-between">
                            <div>
                              <p className="text-sm text-slate-700">Returns</p>
                              <p className="text-lg font-bold text-slate-900">{returnedQty}</p>
                            </div>
                            <div className="flex items-center gap-3">
                              <button
                                onClick={() => setReturnQuantities(r => ({
                                  ...r,
                                  [product.id!]: Math.max(0, (r[product.id!] || 0) - 1)
                                }))}
                                className="w-12 h-12 rounded-lg bg-white text-xl"
                              > </button>
                              <button
                                onClick={() => setReturnQuantities(r => ({
                                  ...r,
                                  [product.id!]: (r[product.id!] || 0) + 1
                                }))}
                                className="w-12 h-12 rounded-lg bg-white text-xl"
                              >+</button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ));
          })()
        )}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white px-4 py-4 shadow-lg">
        <div className="mx-auto max-w-6xl space-y-3">
          <div className="rounded-[24px] bg-slate-900 p-4 text-white">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm">Net Bill</p>
                <p className="text-2xl font-extrabold">{currency} {netBill.toFixed(2)}</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-slate-300">Profile debt after</p>
                <p className="text-lg font-bold">{currency} {newProfileDebt.toFixed(2)}</p>
              </div>
            </div>

            {debtCreated > 0 && (
              <div className="mt-3 rounded-2xl bg-rose-600/20 border border-rose-500/30 px-4 py-2.5 flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-rose-700">{currency} {debtCreated.toFixed(2)} will be added to debt</p>
                  <p className="text-xs text-rose-700/80">Profile after: {currency} {newProfileDebt.toFixed(2)}</p>
                </div>
                <div className="text-sm font-bold text-rose-700">Debt Preview</div>
              </div>
            )}

            {paymentType === "full" && paidNow >= netBill && netBill > 0 && (
              <div className="mt-3 rounded-2xl bg-emerald-500/20 border border-emerald-400/30 px-4 py-2 flex items-center gap-2">
                <span className="font-bold text-emerald-700">Settled  </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => { setPaymentType("full"); setPaymentAmount(netBill > 0 ? netBill.toFixed(2) : "0"); setShowKeypad(false); }}
              className={`relative h-16 rounded-[22px] font-semibold text-sm transition-all ${paymentType === "full" ? "bg-emerald-600 text-white ring-2 ring-emerald-400 ring-offset-2" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
            >
              <span className="block">Full Cash</span>
              <span className="block text-xs opacity-70 mt-0.5">{formatCurrency(netBill)}</span>
            </button>

            <button
              type="button"
              onClick={() => { setPaymentType("partial"); setShowKeypad(true); }}
              className={`relative h-16 rounded-[22px] font-semibold text-sm transition-all ${paymentType === "partial" ? "bg-slate-900 text-white ring-2 ring-slate-500 ring-offset-2" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
            >
              <span className="block">Partial</span>
              <span className="block text-xs opacity-70 mt-0.5">{paidNow > 0 ? formatCurrency(paidNow) : "Enter amount"}</span>
            </button>

            <button
              type="button"
              onClick={() => { setPaymentType("outstanding"); setPaymentAmount("0"); setShowKeypad(false); }}
              className={`relative h-16 rounded-[22px] font-semibold text-sm transition-all ${paymentType === "outstanding" ? "bg-rose-600 text-white ring-2 ring-rose-400 ring-offset-2" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
            >
              <span className="block">Credit Sale</span>
              <span className="block text-xs opacity-70 mt-0.5">Full to debt</span>
            </button>
          </div>

          <button onClick={prepareSubmit} disabled={isLoading} className="w-full h-14 rounded-[22px] bg-slate-900 text-white font-bold text-base hover:bg-slate-800 disabled:opacity-50">{isLoading ? "Saving " : editMode ? "Update Entry" : "Save & Continue"}</button>
        </div>
      </div>

      {showKeypad && (
        <div className="fixed inset-0 bg-black/40 flex items-end z-50">
          <div className="w-full bg-white rounded-t-[28px] px-5 pt-5 pb-8">
            <div className="flex justify-between items-center mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Partial Payment</h3>
                <p className="text-xs text-slate-500 mt-0.5">Bill: {currency} {netBill.toFixed(2)}</p>
              </div>
              <button onClick={() => setShowKeypad(false)} className="h-8 w-8 flex items-center justify-center rounded-full bg-slate-100 text-slate-600 text-sm"> </button>
            </div>

            <div className="mb-4 rounded-2xl bg-slate-50 border border-slate-200 px-5 py-4 text-center">
              <p className="text-xs text-slate-500 mb-1">Collected</p>
              <p className="text-4xl font-bold text-slate-900">{currency} {paymentAmount || "0"}</p>
              {paidNow > 0 && paidNow < netBill && (
                <p className="text-sm text-rose-600 font-semibold mt-2">{currency} {(netBill - paidNow).toFixed(2)} will be added to debt</p>
              )}
              {paidNow >= netBill && paidNow > 0 && (
                <p className="text-sm text-emerald-600 font-semibold mt-2">Full bill covered  </p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 mb-3">
              {[1,2,3,4,5,6,7,8,9].map((n) => (
                <button key={n} onClick={() => setPaymentAmount((s) => (s.replace(".", "") + n).replace(/^0+/, "") || "0")} className="h-16 rounded-2xl bg-slate-100 text-slate-900 text-2xl font-bold">{n}</button>
              ))}
              <button onClick={() => setPaymentAmount((s) => s.slice(0, -1) || "")} className="h-16 rounded-2xl bg-rose-600 text-white text-2xl font-bold"> </button>
              <button onClick={() => setPaymentAmount((s) => (s + "0").replace(/^0+/, ""))} className="h-16 rounded-2xl bg-slate-900 text-white text-2xl font-bold">0</button>
              <button onClick={() => setShowKeypad(false)} className="h-16 rounded-2xl bg-emerald-600 text-white text-2xl font-bold">OK</button>
            </div>
          </div>
        </div>
      )}

      {/*    Duplicate Sale Warning */}
      {showDuplicateWarning && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white shadow-2xl overflow-hidden">
            <div className="bg-amber-600 px-5 py-4">
              <h3 className="text-white text-lg font-bold">  Already Served Today</h3>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-sm text-slate-700">
                You already recorded a sale for <strong>{shop.name}</strong> in this session.
                Are you sure you want to add another entry?
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => { setShowDuplicateWarning(false); setDuplicateProceed(false); }}
                  className="flex-1 h-12 rounded-2xl border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  onClick={() => { setShowDuplicateWarning(false); setDuplicateProceed(true); setShowConfirmReceipt(true); }}
                  className="flex-1 h-12 rounded-2xl bg-slate-900 text-white font-bold hover:bg-slate-800"
                >
                  Add Anyway
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showConfirmReceipt && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="w-full max-w-md rounded-3xl bg-white shadow-2xl overflow-hidden">
            <div className="bg-slate-900 px-5 py-4">
              <h3 className="text-white text-lg font-bold">Confirm Entry</h3>
              <p className="mt-1 text-sm text-slate-300">Review before writing to the register.</p>
            </div>

            <div className="p-5 space-y-3 bg-slate-50">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 divide-y divide-slate-100">
                <div className="pb-3">
                  <p className="text-xs text-slate-500">Shop</p>
                  <p className="font-bold text-slate-900">{shop.name}</p>
                </div>
                <div className="pt-3">
                  <p className="text-xs text-slate-500">Bill</p>
                  <p className="font-bold text-slate-900">{currency} {netBill.toFixed(2)}</p>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2">
                <div className="flex justify-between">
                  <span className="text-sm text-slate-500">Payment</span>
                  <span className="font-bold">{currency} {paidNow.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-sm text-slate-500">Resulting debt</span>
                  <span className="font-bold text-rose-700">{currency} {debtCreated.toFixed(2)}</span>
                </div>
                {debtCreated > 0 && (
                  <div className="mt-2 rounded-2xl bg-rose-50 border border-rose-100 px-3 py-2 text-sm text-rose-700">
                    Debt Added to Profile: {currency} {debtCreated.toFixed(2)}   profile will show {currency} {newProfileDebt.toFixed(2)}
                  </div>
                )}
              </div>
            </div>

            <div className="flex gap-3 p-5 bg-white">
              <button onClick={() => setShowConfirmReceipt(false)} className="flex-1 h-14 rounded-2xl border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50">Cancel</button>
              <button onClick={async () => { setShowConfirmReceipt(false); await handleSubmit(); }} className="flex-1 h-14 rounded-2xl bg-slate-900 text-white font-bold hover:bg-slate-800">Confirm & Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
