import { useState, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { generateDailySummary } from "../logic/businessLogic";
import { supabase } from "../db/supabase";
import db from "../db/localDb";
import { queueOperation } from "../sync/syncEngine";
import { getColomboBusinessDate } from "../utils/businessDate";
import { useAuthStore } from "../store/useStore";

export default function DaySummary() {
  const currency = useAuthStore((s) => s.organization?.currency || "USD");
  const { state } = useLocation();
  const navigate = useNavigate();
  const sessionId = state?.sessionId;

  const [summary, setSummary] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [cashVariance, setCashVariance] = useState<number | null>(null);
  const [varianceExplanation, setVarianceExplanation] = useState("");
  const [varianceSubmitted, setVarianceSubmitted] = useState(false);
  const [showVarianceModal, setShowVarianceModal] = useState(false);
  const [cashInHand, setCashInHand] = useState("");

  useEffect(() => {
    loadSummary();
  }, [sessionId]);

  async function loadSummary() {
    if (!sessionId) return;
    try {
      const data = await generateDailySummary(sessionId);
      // Check if the driver already submitted a variance explanation
      const session = await db.sessions.get(sessionId);
      let summaryData: any = data;
      if (navigator.onLine && session?.remoteId) {
        const { data: serverSummary, error } = await supabase.rpc("driver_session_reconciliation", {
          p_session_id: session.remoteId,
        });
        if (!error && serverSummary) {
          summaryData = {
            ...data,
            totalSales: Number(serverSummary.total_sales || 0),
            totalCollected: Number(serverSummary.total_collected || 0),
            totalExpenses: Number(serverSummary.total_expenses || 0),
            totalReturns: Number(serverSummary.total_returns || 0),
            netDeposit: Number(serverSummary.expected_cash || 0),
            reconciliation: serverSummary,
            serverReconciled: true,
          };
        } else if (error) {
          console.warn("Server reconciliation unavailable; using local projection", error);
        }
      }
      setSummary(summaryData);

      // Calculate cash variance: expected = collected - expenses
      const expectedCash = summaryData.totalCollected - summaryData.totalExpenses;

      if (session?.notes && session.notes.startsWith("CASH_VARIANCE:")) {
        setVarianceSubmitted(true);
        setVarianceExplanation(session.notes.replace("CASH_VARIANCE:", "").trim());
      }

      // If we have summary data, show variance input if expected > 0
      if (expectedCash > 0) {
        setCashInHand(expectedCash.toFixed(2));
      }
    } catch (err) {
      console.error("Failed to load summary:", err);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleSubmitVariance() {
    if (!sessionId || !cashVariance) return;
    
    const expectedCash = (summary?.totalCollected || 0) - (summary?.totalExpenses || 0);
    const reportedCash = parseFloat(cashInHand) || 0;
    const variance = reportedCash - expectedCash;
    
    if (Math.abs(variance) > 0.01 && !varianceExplanation.trim()) {
      alert("Please provide an explanation for the cash variance.");
      return;
    }

    // Save variance explanation to session notes
    const note = `CASH_VARIANCE: Expected ${currency} ${expectedCash.toFixed(2)}, Reported ${currency} ${reportedCash.toFixed(2)}, Variance ${currency} ${variance.toFixed(2)}. Reason: ${varianceExplanation.trim() || "No difference"}`;
    await db.sessions.update(sessionId, { notes: note });
    
    // Persist through the authoritative RPC when online. Drivers must not
    // update route_sessions directly because that bypasses the server-side
    // cash calculation and is rejected by RLS.
    const session = await db.sessions.get(sessionId);
    if (!session?.remoteId) {
      alert("This session has not reached the server yet. Reconnect and sync before submitting cash verification.");
      return;
    }

    if (navigator.onLine) {
      const { error } = await supabase.rpc("record_driver_cash_variance", {
        p_session_id: session.remoteId,
        p_reported_cash: reportedCash,
        p_explanation: varianceExplanation.trim() || "No difference",
      });
      if (error) throw error;
    } else {
      // Queue the RPC itself, not a route_sessions update. This is replay-safe
      // for a session because the server replaces the session's variance note.
      await queueOperation("session_variance", "insert", {
        session_id: session.remoteId,
        reported_cash: reportedCash,
        explanation: varianceExplanation.trim() || "No difference",
      });
    }
    
    setVarianceSubmitted(true);
    setShowVarianceModal(false);
    alert("Cash variance recorded. Thank you.");
  }

  function checkAndShowVariance() {
    if (!summary) return;
    const expectedCash = summary.totalCollected - summary.totalExpenses;
    const reportedCash = parseFloat(cashInHand) || 0;
    
    if (Math.abs(reportedCash - expectedCash) > 0.01 && !varianceSubmitted) {
      setCashVariance(reportedCash - expectedCash);
      setShowVarianceModal(true);
    } else {
      alert("Cash matches expected amount. No variance.");
    }
  }

  if (isLoading || !summary) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <p className="text-gray-500">Loading summary...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-20">
      {/* Header */}
      <div className="bg-white border-b px-4 py-4 sticky top-0 z-10 shadow-sm">
        <button
          onClick={() => navigate(-1)}
          className="text-gray-600 text-sm mb-2 hover:text-gray-900"
        >
          ← Back
        </button>
        <h1 className="text-xl font-bold text-gray-900">Day Summary</h1>
        <p className="text-xs text-gray-500 mt-1">
          Business date: {getColomboBusinessDate()}
        </p>
      </div>

      <div className="px-4 py-4 space-y-4">
        {/* Key Metrics */}
        <div className="grid grid-cols-2 gap-3">
          {[
            { label: "Sales", value: summary.totalSales.toFixed(2), color: "text-blue-600", bg: "bg-blue-50" },
            { label: "Collected", value: summary.totalCollected.toFixed(2), color: "text-green-600", bg: "bg-green-50" },
            { label: "Expenses", value: summary.totalExpenses.toFixed(2), color: "text-orange-600", bg: "bg-orange-50" },
            { label: "Returns", value: summary.totalReturns.toFixed(2), color: "text-red-600", bg: "bg-red-50" },
          ].map((metric) => (
            <div key={metric.label} className={`rounded-lg border p-4 ${metric.bg}`}>
              <p className="text-xs text-gray-600 mb-1">{metric.label}</p>
              <p className={`text-lg font-bold ${metric.color}`}>
                {currency} {metric.value}
              </p>
            </div>
          ))}
        </div>

        {/* Net Deposit (Highlighted) */}
        <div className="bg-black text-white rounded-lg p-6 text-center">
          <p className="text-sm text-gray-300 mb-2">Net Deposit</p>
          <p className="text-4xl font-bold">{currency} {summary.netDeposit.toFixed(2)}</p>
          <p className="text-xs text-gray-400 mt-3">
            {summary.totalCollected.toFixed(2)} - {summary.totalExpenses.toFixed(2)}
          </p>
        </div>

        {/* 🔒 Cash Variance Section */}
        <div className={`rounded-lg border p-4 ${varianceSubmitted ? "bg-green-50 border-green-200" : "bg-amber-50 border-amber-200"}`}>
          <p className="font-semibold text-gray-900 mb-2">💵 Cash in Hand Verification</p>
          {varianceSubmitted ? (
            <div className="text-sm text-green-700">
              ✓ Variance explanation submitted
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="text-xs text-gray-600 block mb-1">
                  Expected: <strong>{currency} {(summary.totalCollected - summary.totalExpenses).toFixed(2)}</strong>
                </label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="Enter actual cash in hand..."
                  className="w-full h-10 px-3 border rounded-lg text-sm"
                  value={cashInHand}
                  onChange={e => setCashInHand(e.target.value)}
                />
              </div>
              {parseFloat(cashInHand || "0") !== (summary.totalCollected - summary.totalExpenses) && (
                <div className="text-xs text-amber-700 bg-amber-100 rounded-lg px-3 py-2">
                  ⚠ Variance detected: {currency} {(parseFloat(cashInHand || "0") - (summary.totalCollected - summary.totalExpenses)).toFixed(2)}
                </div>
              )}
              <button
                onClick={checkAndShowVariance}
                disabled={!cashInHand}
                className="w-full h-10 rounded-lg bg-slate-900 text-white text-sm font-semibold disabled:opacity-50"
              >
                Verify & Submit Cash
              </button>
            </div>
          )}
        </div>

        {/* Outstanding Age Alert */}
        {summary.outstandingWarning && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4">
            <p className="font-semibold text-red-800 mb-1">⚠ Outstanding Alert</p>
            <p className="text-sm text-red-700">{summary.outstandingWarning}</p>
          </div>
        )}

        {/* Shops Visited */}
        <div className="bg-white rounded-lg border p-4">
          <p className="text-sm font-semibold text-gray-700 mb-2">Shops Visited</p>
          <p className="text-2xl font-bold text-gray-900">{summary.shopsVisited} shops</p>
        </div>

        {/* Product Breakdown */}
        {summary.productBreakdown.length > 0 && (
          <div className="bg-white rounded-lg border overflow-hidden">
            <div className="px-4 py-3 border-b bg-gray-50">
              <h3 className="font-semibold text-gray-700">Product Sales</h3>
            </div>
            <div className="divide-y">
              {summary.productBreakdown.map((product: any) => (
                <div key={product.name} className="px-4 py-3 flex justify-between items-center">
                  <div>
                    <p className="font-medium text-gray-900">{product.name}</p>
                    <p className="text-xs text-gray-500">{product.qty} units</p>
                  </div>
                  <p className="font-semibold text-gray-900">
                    {currency} {product.amount.toFixed(2)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Expenses Breakdown */}
        {summary.expenses.length > 0 && (
          <div className="bg-white rounded-lg border overflow-hidden">
            <div className="px-4 py-3 border-b bg-gray-50">
              <h3 className="font-semibold text-gray-700">Expenses</h3>
            </div>
            <div className="divide-y">
              {summary.expenses.map((expense: any) => (
                <div key={expense.id} className="px-4 py-3 flex justify-between items-center">
                  <div>
                    <p className="font-medium text-gray-900 capitalize">
                      {expense.category}
                    </p>
                    {expense.description && (
                      <p className="text-xs text-gray-500">{expense.description}</p>
                    )}
                  </div>
                  <p className="font-semibold text-gray-900">
                    {currency} {expense.amount.toFixed(2)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Variance Explanation Modal */}
      {showVarianceModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white shadow-2xl overflow-hidden">
            <div className="bg-rose-600 px-5 py-4">
              <h3 className="text-white text-lg font-bold">Cash Variance Detected</h3>
            </div>
            <div className="p-5 space-y-4">
              <div className="rounded-2xl bg-rose-50 border border-rose-100 p-3">
                <p className="text-sm text-rose-700 font-semibold">
                  Variance: {currency} {cashVariance?.toFixed(2)}
                </p>
                <p className="text-xs text-rose-600 mt-1">
                  Expected {currency} {((summary?.totalCollected || 0) - (summary?.totalExpenses || 0)).toFixed(2)} 
                  {" → "} Reported {currency} {parseFloat(cashInHand || "0").toFixed(2)}
                </p>
              </div>
              <p className="text-sm text-slate-700">
                Please explain why the cash doesn't match:
              </p>
              <textarea
                rows={3}
                placeholder="e.g. Gave 200 discount to Perera, or paid bridge toll from collected cash..."
                className="w-full border rounded-2xl p-3 text-sm resize-none"
                value={varianceExplanation}
                onChange={e => setVarianceExplanation(e.target.value)}
              />
              <button
                onClick={handleSubmitVariance}
                disabled={!varianceExplanation.trim()}
                className="w-full h-12 rounded-2xl bg-rose-600 text-white font-bold disabled:opacity-50"
              >
                Submit Explanation
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Button */}
      <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 p-4">
        <button
          onClick={() => navigate("/driver/dashboard")}
          className="w-full h-12 bg-black text-white rounded-lg font-semibold hover:bg-gray-800"
        >
          Back to Route →
        </button>
      </div>
    </div>
  );
}
