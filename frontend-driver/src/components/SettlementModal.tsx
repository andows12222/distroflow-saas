import { useState, useEffect } from "react";
import { supabase } from "../db/supabase";
import db from "../db/localDb";
import { queueOperation } from "../sync/syncEngine";
import { useAuthStore } from "../store/useStore";

interface Props {
  shop: any;
  session: any;
  isOnline: boolean;
  onClose: () => void;
  onSaved: (shopId: string, amount: number) => void;
}

type EntryMode = "collect" | "return_goods";

export default function SettlementModal({
  shop,
  session,
  isOnline,
  onClose,
  onSaved,
}: Props) {
  const organization = useAuthStore((s) => s.organization);
  const currency = organization?.currency || "USD";
  const unitLabel = organization?.unit_label || "unit";
  const [outstandingByDate, setOutstandingByDate] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [selectedDates, setSelectedDates] = useState<Set<string>>(new Set());
  const [transactionHistory, setTransactionHistory] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [returnQtys, setReturnQtys] = useState<Record<string, number>>({});
  const [totalOutstanding, setTotalOutstanding] = useState(0);
  const [settlementAmount, setSettlementAmount] = useState("");
  const [settlementNote, setSettlementNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<EntryMode>("collect");

  const shopId = shop.remoteId || shop.id;

  useEffect(() => {
    loadProducts();
    loadTransactionHistory();
    loadOutstandingHistory();
  }, []);

  async function loadProducts() {
    const prods = await db.products.filter((p) => p.is_active === true && Number(p.price_per_unit) > 0).toArray();
    setProducts(prods);
  }

  async function loadTransactionHistory() {
    try {
      const payments = await db.payments
        .filter(
          (p) => p.shopId === shop.id || p.shopId === Number(shop.remoteId)
        )
        .toArray();
      const history = payments
        .sort((a, b) => new Date(b.paid_at).getTime() - new Date(a.paid_at).getTime())
        .map((payment) => ({
          type: "payment",
          amount: payment.amount,
          note: payment.notes,
          paid_at: payment.paid_at,
        }));
      setTransactionHistory(history);
    } catch (err) {
      console.error("Failed to load transaction history:", err);
    }
  }

  async function loadOutstandingHistory() {
    setLoadingHistory(true);
    try {
      if (isOnline) {
        // The date-breakdown view is not part of the tracked schema and can
        // be absent on a fresh project. The driver RPC is the authoritative
        // balance source and is also the same source used by the dashboard.
        const { data: balances, error: balanceError } = await supabase.rpc(
          "driver_outstanding_balances"
        );
        if (balanceError) throw balanceError;

        const balance = (balances || []).find((row: any) =>
          String(row.shop_id) === String(shopId) ||
          String(row.shop_name || "").trim().toLowerCase() ===
            String(shop.name || "").trim().toLowerCase()
        );
        const total = Math.max(0, Number(balance?.outstanding_amount || 0));

        // Keep the optional date breakdown when deployed, but never make the
        // ability to collect depend on that optional view being present.
        const { data, error } = await supabase
          .from("shop_outstanding_by_date")
          .select("*")
          .eq("shop_id", shopId)
          .gt("outstanding_for_date", 0)
          .order("sale_date", { ascending: true });
        setOutstandingByDate(error ? [] : data || []);
        setTotalOutstanding(total);
        setSettlementAmount(total.toFixed(2));
        setSelectedDates(new Set((error ? [] : data || []).map((r: any) => r.sale_date)));
      } else {
        const [allSales, allPayments, allReturns] = await Promise.all([
          db.sales
            .filter((s) =>
              s.shopId === shop.id || s.shopId === Number(shop.remoteId)
            )
            .toArray(),
          db.payments
            .filter((p) =>
              p.shopId === shop.id || p.shopId === Number(shop.remoteId)
            )
            .toArray(),
          db.returns
            .filter((r) =>
              r.shopId === shop.id || r.shopId === Number(shop.remoteId)
            )
            .toArray(),
        ]);

        const sold = allSales.reduce((s, r) => s + r.unit_price * r.quantity, 0);
        const paid = allPayments.reduce((s, r) => s + r.amount, 0);
        const returned = allReturns.reduce((s, r) => s + r.unit_price * r.quantity, 0);
        const total = Math.max(0, sold - paid - returned);
        setTotalOutstanding(total);
        setSettlementAmount(total.toFixed(2));
      }
    } catch (err) {
      console.error("Failed to load outstanding history:", err);
    } finally {
      setLoadingHistory(false);
    }
  }

  function toggleDateSelection(date: string) {
    setSelectedDates((prev) => {
      const next = new Set(prev);
      if (next.has(date)) {
        next.delete(date);
      } else {
        next.add(date);
      }
      const selectedTotal = outstandingByDate
        .filter((r) => next.has(r.sale_date))
        .reduce((s, r) => s + r.outstanding_for_date, 0);
      setSettlementAmount(selectedTotal.toFixed(2));
      return next;
    });
  }

  function selectAllDates() {
    setSelectedDates(new Set(outstandingByDate.map((r) => r.sale_date)));
    setSettlementAmount(totalOutstanding.toFixed(2));
  }

  function clearAllDates() {
    setSelectedDates(new Set());
    setSettlementAmount("0");
  }

  const returnsTotal = products.reduce((sum, p) => {
    return sum + (returnQtys[p.id] || 0) * p.price_per_unit;
  }, 0);

  async function handleSaveCashCollection() {
    if (saving) return;
    const amount = Number(settlementAmount || "0");
    if (!Number.isFinite(amount) || amount <= 0) {
      alert("Enter a valid collection amount greater than zero.");
      return;
    }
    if (amount > totalOutstanding + 0.01) {
      alert(`Collection blocked. This shop's current outstanding is only ${currency} ${totalOutstanding.toFixed(2)}.`);
      return;
    }
    setSaving(true);
    const timestamp = new Date().toISOString();

    const datesNote = selectedDates.size > 0
      ? `Dates: ${[...selectedDates].sort().join(", ")}`
      : "General outstanding collection";
    const fullNote = [datesNote, settlementNote].filter(Boolean).join(" | ");

    try {
      if (!session?.id || session.status !== "active") {
        throw new Error("The route session is not active. Return to the dashboard and refresh before collecting payment.");
      }
      if (!session?.remoteId) {
        throw new Error("No synced route session is available. Return to the dashboard while online before recording this payment.");
      }
      const paymentData = {
        sessionId: session?.id as number,
        shopId: shop.id as number,
        amount,
        payment_type: "outstanding" as const,
        notes: fullNote,
        paid_at: timestamp,
        synced: false,
        localId: crypto.randomUUID(),
      };
      const localDbId = await db.payments.add(paymentData as any);
      await queueOperation("payments", "insert", {
        ...paymentData,
        session_id: session?.remoteId,
        localDbId,
      });

      const newTotal = Math.max(0, totalOutstanding - amount);
      setTotalOutstanding(newTotal);
      setTransactionHistory((prev) => [
        { type: "payment", amount, note: fullNote, paid_at: timestamp },
        ...prev,
      ]);
      onSaved(shopId, amount);
      alert(`✓ ${currency} ${amount.toFixed(2)} collected from ${shop.name}`);
    } catch (err: any) {
      alert("Failed to save: " + err.message);
      setSaving(false);
    }
  }

  async function handleSaveGoodsReturn() {
    if (saving) return;
    const hasReturns = Object.values(returnQtys).some((q) => q > 0);
    if (!hasReturns) {
      alert("Enter at least one product quantity to return.");
      return;
    }
    const invalidReturn = Object.values(returnQtys).some((q) => !Number.isFinite(Number(q)) || Number(q) < 0 || !Number.isInteger(Number(q)));
    if (invalidReturn) {
      alert("Return quantities must be whole numbers greater than or equal to zero.");
      return;
    }
    setSaving(true);
    const timestamp = new Date().toISOString();

    try {
      if (!session?.id || session.status !== "active") {
        throw new Error("The route session is not active. Return to the dashboard and refresh before recording a return.");
      }
      if (!session?.remoteId) {
        throw new Error("No synced route session is available. Return to the dashboard while online before recording this return.");
      }
      for (const product of products) {
        const qty = returnQtys[product.id] || 0;
        if (qty <= 0) continue;

        const returnData = {
          sessionId: session?.id,
          shopId: shop.id,
          productId: product.id,
          quantity: qty,
          reason: "returned",
          unit_price: product.price_per_unit,
          returned_at: timestamp,
          synced: false,
          localId: crypto.randomUUID(),
        };

        const localDbId = await db.returns.add(returnData as any);
        await queueOperation("returns", "insert", {
          ...returnData,
          session_id: session?.remoteId,
          localDbId,
        });
      }

      if (returnsTotal > 0) {
        const creditNote = `Goods returned by customer — ${currency} ${returnsTotal.toFixed(2)} credit against outstanding${settlementNote ? " | " + settlementNote : ""}`;
        void creditNote;
      }

      const newTotal = Math.max(0, totalOutstanding - returnsTotal);
      setTotalOutstanding(newTotal);
      setTransactionHistory((prev) => [
        { type: "return_credit", amount: returnsTotal, note: `Returned goods credit${settlementNote ? ` | ${settlementNote}` : ""}`, paid_at: timestamp },
        ...prev,
      ]);
      onSaved(shopId, returnsTotal);
      alert(`✓ Goods return recorded. ${currency} ${returnsTotal.toFixed(2)} credited against outstanding.`);
    } catch (err: any) {
      alert("Failed to save return: " + err.message);
      setSaving(false);
    }
  }

  function formatDateLabel(dateValue: string) {
    const date = new Date(dateValue);
    const diffDays = Math.floor((Date.now() - date.getTime()) / 86400000);
    if (diffDays === 0) return "Today";
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 7) return `${diffDays} days ago`;
    if (diffDays < 14) return "1 week ago";
    if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`;
    return `${Math.floor(diffDays / 30)} month(s) ago`;
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-end z-50">
      <div className="w-full bg-white rounded-t-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b flex-shrink-0">
          <div>
            <h3 className="font-bold text-gray-900 text-lg">Outstanding Settlement</h3>
            <p className="text-sm text-gray-500">{shop.name}</p>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 text-2xl w-8 h-8 flex items-center justify-center hover:text-gray-700"
          >
            ×
          </button>
        </div>

        <div className="flex border-b flex-shrink-0">
          <button
            onClick={() => setMode("collect")}
            className={`flex-1 py-3 text-sm font-semibold transition-colors ${
              mode === "collect"
                ? "border-b-2 border-black text-black"
                : "text-gray-500 hover:text-gray-700"
            }`}
          >
            💵 Cash / Bank Transfer
          </button>
          <button
            onClick={() => setMode("return_goods")}
            className={`flex-1 py-3 text-sm font-semibold transition-colors ${
              mode === "return_goods"
                ? "border-b-2 border-black text-black"
                : "text-gray-500 hover:text-gray-700"
            }`}
          >
            📦 Return Goods
          </button>
        </div>

        <div className="overflow-y-auto flex-1 px-5 py-4 space-y-4">
          <div className={`rounded-xl p-3 flex items-center justify-between ${
            totalOutstanding === 0 ? "bg-emerald-50 border border-emerald-200" : "bg-red-50 border border-red-200"
          }`}>
            <span className={`text-sm font-medium ${
              totalOutstanding === 0 ? "text-emerald-700" : "text-[#6a0d0e]"
            }`}>Total outstanding</span>
            <span className={`text-xl font-bold ${
              totalOutstanding === 0 ? "text-emerald-700" : "text-[#6a0d0e]"
            }`}>
              {totalOutstanding === 0 ? "${currency} 0.00" : `${currency} ${totalOutstanding.toFixed(2)}`}
            </span>
          </div>

          {totalOutstanding === 0 && (
            <div className="flex items-center gap-2 text-emerald-600 text-sm font-semibold">
              <span>✓</span>
              <span>Account fully settled</span>
            </div>
          )}

          {mode === "collect" && (
            <>
              {loadingHistory ? (
                <p className="text-sm text-gray-400 text-center py-4">Loading history...</p>
              ) : outstandingByDate.length > 0 ? (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs text-gray-500 font-medium uppercase tracking-wide">
                      Select which dates to settle
                    </p>
                    <div className="flex gap-2">
                      <button
                        onClick={selectAllDates}
                        className="text-xs text-blue-600 underline"
                      >
                        All
                      </button>
                      <button
                        onClick={clearAllDates}
                        className="text-xs text-gray-500 underline"
                      >
                        None
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {outstandingByDate.map((row) => {
                      const isSelected = selectedDates.has(row.sale_date);
                      return (
                        <button
                          key={row.sale_date}
                          onClick={() => toggleDateSelection(row.sale_date)}
                          className={`w-full flex items-center justify-between px-4 py-3 rounded-xl border-2 transition-all text-left ${
                            isSelected
                              ? "bg-black text-white border-black"
                              : "bg-white border-gray-200 hover:border-gray-400"
                          }`}
                        >
                          <div>
                            <p className="font-semibold text-sm">
                              {new Date(row.sale_date).toLocaleDateString("en-US", {
                                weekday: "short",
                                month: "short",
                                day: "numeric",
                                year: "numeric",
                              })}
                            </p>
                            <p className={`text-xs mt-0.5 ${isSelected ? "text-gray-300" : "text-gray-500"}`}>
                              {formatDateLabel(row.sale_date)} · Sold {currency} {Number(row.sold_amount || 0).toFixed(2)}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-sm">
                              {currency} {Number(row.outstanding_for_date || 0).toFixed(2)}
                            </span>
                            <span className={`w-5 h-5 rounded-full border-2 flex items-center justify-center text-xs flex-shrink-0 ${
                              isSelected
                                ? "border-white bg-white text-black"
                                : "border-gray-300"
                            }`}>
                              {isSelected ? "✓" : ""}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : !loadingHistory && (
                <p className="text-sm text-gray-500 text-center py-2">
                  No date breakdown available offline
                </p>
              )}

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-gray-500 font-medium">
                    Amount collected ({currency})
                  </label>
                  <button
                    type="button"
                    onClick={() => setSettlementAmount(totalOutstanding.toFixed(2))}
                    className="text-xs font-semibold text-black hover:text-gray-700"
                  >
                    Full amount
                  </button>
                </div>
                <input
                  type="number"
                  className="w-full h-14 px-4 border-2 rounded-xl text-2xl font-bold text-gray-900 focus:border-black outline-none"
                  value={settlementAmount}
                  onChange={(e) => setSettlementAmount(e.target.value)}
                  placeholder="0.00"
                />
                {parseFloat(settlementAmount || "0") > totalOutstanding && (
                  <p className="text-xs text-orange-600 mt-1">
                    ⚠ Amount exceeds total outstanding
                  </p>
                )}
                {parseFloat(settlementAmount || "0") > 0 && parseFloat(settlementAmount || "0") < totalOutstanding && (
                  <p className="text-xs text-blue-600 mt-1">
                    Partial payment — {currency} {(totalOutstanding - parseFloat(settlementAmount)).toFixed(2)} will remain outstanding
                  </p>
                )}
              </div>
            </>
          )}

          {mode === "return_goods" && (
            <>
              <p className="text-sm text-gray-600">
                Customer returning goods against their outstanding balance. Select quantities returned:
              </p>
              <div className="space-y-2">
                {products.map((product) => {
                  const qty = returnQtys[product.id] || 0;
                  return (
                    <div
                      key={product.id}
                      className={`rounded-xl border p-3 flex items-center justify-between ${
                        qty > 0 ? "border-green-300 bg-green-50" : "border-gray-200 bg-white"
                      }`}
                    >
                      <div>
                        <p className="font-semibold text-sm text-gray-900">{product.name}</p>
                        <p className="text-xs text-gray-500">
                          {currency} {product.price_per_unit} each · {product.size_kg} {unitLabel}
                        </p>
                        {qty > 0 && (
                          <p className="text-xs text-green-700 font-medium mt-0.5">
                            Credit: {currency} {(qty * product.price_per_unit).toFixed(2)}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setReturnQtys((r) => ({
                            ...r,
                            [product.id]: Math.max(0, (r[product.id] || 0) - 1),
                          }))}
                          className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center text-xl font-bold active:scale-95"
                        >
                          −
                        </button>
                        <span className="w-8 text-center font-bold text-lg">{qty}</span>
                        <button
                          onClick={() => setReturnQtys((r) => ({
                            ...r,
                            [product.id]: (r[product.id] || 0) + 1,
                          }))}
                          className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center text-xl font-bold active:scale-95"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {returnsTotal > 0 && (
                <div className="bg-green-50 border border-green-200 rounded-xl p-3">
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-green-700 font-medium">
                      Total credit against outstanding
                    </span>
                    <span className="text-lg font-bold text-green-700">
                      {currency} {returnsTotal.toFixed(2)}
                    </span>
                  </div>
                  {returnsTotal < totalOutstanding && (
                    <p className="text-xs text-green-600 mt-1">
                      Remaining outstanding after return: {currency} {(totalOutstanding - returnsTotal).toFixed(2)}
                    </p>
                  )}
                  {returnsTotal >= totalOutstanding && (
                    <p className="text-xs text-green-700 font-medium mt-1">
                      ✓ This fully clears the outstanding balance
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Transaction history</p>
              <span className="text-xs text-slate-400">Recent activity</span>
            </div>
            {transactionHistory.length > 0 ? (
              <div className="space-y-2">
                {transactionHistory.slice(0, 5).map((entry, index) => (
                  <div key={index} className="rounded-2xl bg-white border border-slate-200 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm font-semibold text-slate-900">
                        {entry.type === "payment" ? "Payment" : "Return credit"}
                      </span>
                      <span className="text-sm font-semibold text-slate-900">
                        {currency} {Number(entry.amount).toFixed(2)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">{new Date(entry.paid_at).toLocaleString()}</p>
                    {entry.note && <p className="text-xs text-slate-400 mt-1 truncate">{entry.note}</p>}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-500">No previous outstanding transactions recorded yet.</p>
            )}
          </div>

          <div>
            <label className="text-xs text-gray-500 font-medium block mb-1">
              Note (optional)
            </label>
            <input
              type="text"
              placeholder={
                mode === "collect"
                  ? "e.g. Cash, bank transfer, cheque..."
                  : "e.g. Goods in good condition, damaged packaging..."
              }
              className="w-full h-10 px-3 border rounded-xl text-sm"
              value={settlementNote}
              onChange={(e) => setSettlementNote(e.target.value)}
            />
          </div>

          {!isOnline && (
            <div className="bg-orange-50 border border-orange-200 rounded-xl p-3">
              <p className="text-xs text-orange-700 font-medium">
                ○ Offline — will sync when you reconnect
              </p>
            </div>
          )}
        </div>

        <div className="px-5 py-4 border-t flex-shrink-0 space-y-2">
          {mode === "collect" ? (
            <button
              onClick={handleSaveCashCollection}
              disabled={saving || parseFloat(settlementAmount || "0") <= 0}
              className="w-full h-14 bg-black text-white rounded-xl font-bold text-base disabled:opacity-40 active:scale-95 transition-all"
            >
              {saving
                ? "Saving..."
                : `Record ${currency} ${parseFloat(settlementAmount || "0").toFixed(2)} collected`
              }
            </button>
          ) : (
            <button
              onClick={handleSaveGoodsReturn}
              disabled={saving || returnsTotal <= 0}
              className="w-full h-14 bg-green-700 text-white rounded-xl font-bold text-base disabled:opacity-40 active:scale-95 transition-all"
            >
              {saving
                ? "Saving..."
                : returnsTotal > 0
                  ? `Record return — ${currency} ${returnsTotal.toFixed(2)} credit`
                  : "Select products to return"
              }
            </button>
          )}
          <button
            onClick={onClose}
            className="w-full h-10 border rounded-xl text-sm text-gray-600 hover:bg-gray-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
