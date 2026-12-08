import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { createOrganizationWorkspace, getUserContext } from "../db/supabase";
import { useAuthStore } from "../store/useStore";

const BUSINESS_TYPES = [
  { value: "distribution", label: "Wholesale & Route Distribution" },
  { value: "flour_mill", label: "Flour & Grain Distribution" },
  { value: "food_beverage", label: "Food & Beverage" },
  { value: "bakery", label: "Bakery & Confectionery" },
  { value: "dairy", label: "Dairy & Chilled Goods" },
  { value: "water", label: "Water & Bottled Drinks" },
  { value: "fmcg", label: "FMCG / Consumer Goods" },
  { value: "other", label: "Other Field Distribution" },
];

const CURRENCIES = ["USD", "EUR", "GBP", "LKR", "INR", "AUD", "CAD", "AED", "SGD"];
const UNITS = ["kg", "L", "pcs", "box", "pack", "bag", "unit"];

export default function OnboardingPage() {
  const navigate = useNavigate();
  const { session, setOrganization, setUserRole, setNeedsOnboarding } = useAuthStore();
  const [businessName, setBusinessName] = useState("");
  const [businessType, setBusinessType] = useState("distribution");
  const [currency, setCurrency] = useState("USD");
  const [unitLabel, setUnitLabel] = useState("unit");
  const [timezone, setTimezone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  );
  const [ownerName, setOwnerName] = useState(
    () => (session?.user?.user_metadata?.name as string) || ""
  );
  const [error, setError] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!businessName.trim()) {
      setError("Please enter your business name.");
      return;
    }

    setIsSaving(true);
    setError("");
    try {
      const org = await createOrganizationWorkspace({
        businessName: businessName.trim(),
        businessType,
        currency,
        unitLabel,
        timezone,
        ownerName: ownerName.trim() || undefined,
      });

      if (session?.user?.id) {
        const ctx = await getUserContext(session.user.id);
        setUserRole(ctx.role || "admin");
        setOrganization(ctx.organization || org);
        setNeedsOnboarding(false);
      } else {
        setOrganization(org);
        setUserRole("admin");
        setNeedsOnboarding(false);
      }

      navigate("/admin/dashboard");
    } catch (err: any) {
      setError(err?.message || "Failed to create workspace.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-slate-900 to-slate-800 px-4 py-10">
      <div className="bg-white rounded-2xl p-8 shadow-2xl w-full max-w-lg">
        <h1 className="text-2xl font-bold text-slate-900 mb-1">Set up your business workspace</h1>
        <p className="text-sm text-slate-500 mb-6">
          Customize DistroFlow for your products, currency, and delivery timezone. You can change these anytime in Settings.
        </p>

        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Business Name *</label>
            <input
              type="text"
              value={businessName}
              onChange={(e) => setBusinessName(e.target.value)}
              placeholder="e.g. Metro Beverage Distributors"
              className="w-full h-11 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Your Name</label>
            <input
              type="text"
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
              placeholder="e.g. Alex Morgan"
              className="w-full h-11 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Business Type</label>
            <select
              value={businessType}
              onChange={(e) => setBusinessType(e.target.value)}
              className="w-full h-11 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500 bg-white"
            >
              {BUSINESS_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Currency</label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full h-11 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500 bg-white"
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Product Unit Label</label>
              <select
                value={unitLabel}
                onChange={(e) => setUnitLabel(e.target.value)}
                className="w-full h-11 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500 bg-white"
              >
                {UNITS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Timezone</label>
            <input
              type="text"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="UTC"
              className="w-full h-11 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
            />
          </div>

          {error && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-red-700 text-sm">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={isSaving}
            className="w-full bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold py-3 rounded-lg transition-colors"
          >
            {isSaving ? "Creating workspace..." : "Launch Workspace"}
          </button>
        </form>
      </div>
    </div>
  );
}
