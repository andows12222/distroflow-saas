import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import db from "../db/localDb";
import { supabase } from "../db/supabase";
import { queueOperation } from "../sync/syncEngine";
import { getColomboBusinessDate } from "../utils/businessDate";
import { useAuthStore } from "../store/useStore";

const CATEGORIES = [
  { key: "fuel", label: "Fuel", icon: "⛽" },
  { key: "maintenance", label: "Maintenance", icon: "🔧" },
  { key: "food", label: "Food", icon: "🍽️" },
  { key: "other", label: "Other", icon: "📝" },
];

export default function ExpenseEntry() {
  const currency = useAuthStore((s) => s.organization?.currency || "USD");
  const navigate = useNavigate();
  const [category, setCategory] = useState<"fuel" | "maintenance" | "food" | "other">("fuel");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  async function handleSave() {
    const numericAmount = Number(amount);
    if (!amount.trim() || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      alert("Enter a valid expense amount greater than zero.");
      return;
    }
    if (isLoading) return;

    setIsLoading(true);
    try {
      const today = getColomboBusinessDate();
      let session = await db.sessions.where("session_date").equals(today).first();

      if (!session) {
        alert("No active session found");
        setIsLoading(false);
        return;
      }

      if (session.id == null) {
        alert("No active session found");
        setIsLoading(false);
        return;
      }

      if (session.status !== "active") {
        alert("This route session is not active. Expenses can only be recorded during an active route.");
        setIsLoading(false);
        return;
      }

      if (!session.remoteId) {
        alert("No synced route session is available. Return to the dashboard while online before recording expenses.");
        setIsLoading(false);
        return;
      }

      if (navigator.onLine) {
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError) throw authError;
        if (!user) throw new Error("Not authenticated");

        const { data: remoteSession, error: sessionError } = await supabase
          .from("route_sessions")
          .select("id, driver_id, session_date, status")
          .eq("driver_id", user.id)
          .eq("session_date", today)
          .eq("status", "active")
          .maybeSingle();
        if (sessionError) throw sessionError;
        if (!remoteSession || (session.remoteId && String(session.remoteId) !== String(remoteSession.id))) {
          throw new Error("The route session is no longer active. Return to the dashboard for the latest status.");
        }
      }

      const expenseData = {
        sessionId: session.id,
        category,
        amount: numericAmount,
        description,
        spent_at: new Date().toISOString(),
        synced: false,
        localId: crypto.randomUUID(),
      };

      const localDbId = await db.expenses.add(expenseData);
      await queueOperation("expenses", "insert", {
        ...expenseData,
        session_id: session.remoteId,
        localDbId,
      });

      navigate(-1);
    } catch (err) {
      console.error("Failed to save expense:", err);
      alert(`Error saving expense: ${err instanceof Error ? err.message : "Please try again."}`);
    } finally {
      setIsLoading(false);
    }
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
        <h1 className="text-xl font-bold text-gray-900">Log Expense</h1>
      </div>

      <div className="px-4 py-4 space-y-4">
        {/* Category Selector */}
        <div>
          <label className="text-sm font-semibold text-gray-700 block mb-2">Category</label>
          <div className="grid grid-cols-2 gap-2">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() => setCategory(cat.key as any)}
                className={`p-4 rounded-lg border-2 text-left transition-all ${
                  category === cat.key
                    ? "bg-black text-white border-black"
                    : "bg-white border-gray-200 hover:border-gray-400"
                }`}
              >
                <span className="text-2xl block mb-1">{cat.icon}</span>
                <span className="font-semibold text-sm">{cat.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Amount Input */}
        <div className="bg-white rounded-lg border p-4">
          <label className="text-sm font-semibold text-gray-700 block mb-2">
            Amount ({currency})
          </label>
          <input
            type="number"
            placeholder="0.00"
            className="w-full h-12 px-3 text-lg border border-gray-300 rounded-lg"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </div>

        {/* Description Input */}
        <div className="bg-white rounded-lg border p-4">
          <label className="text-sm font-semibold text-gray-700 block mb-2">
            Notes (optional)
          </label>
          <textarea
            rows={3}
            placeholder="Description..."
            className="w-full border border-gray-300 rounded-lg p-3 resize-none"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </div>

      {/* Bottom Button */}
      <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 p-4">
        <button
          type="button"
          onClick={handleSave}
          disabled={isLoading}
          className="w-full h-12 bg-black text-white rounded-lg font-semibold hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isLoading ? "Saving..." : "Save Expense"}
        </button>
      </div>
    </div>
  );
}
