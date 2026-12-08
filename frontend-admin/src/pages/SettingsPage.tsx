import { useState, useEffect } from "react";
import { createEphemeralClient, supabase, updateOrganizationSettings } from "../db/supabase";
import { useLang } from "../i18n/LanguageContext";
import { useAuthStore } from "../store/useStore";
import WinterThemeControl from "../components/WinterThemeControl";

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

export default function SettingsPage() {
  const { t } = useLang();
  const { organization, setOrganization } = useAuthStore();

  const [bizForm, setBizForm] = useState({
    name: organization?.name || "",
    business_type: organization?.business_type || "distribution",
    currency: organization?.currency || "USD",
    unit_label: organization?.unit_label || "unit",
    timezone: organization?.timezone || "UTC",
  });
  const [savingBiz, setSavingBiz] = useState(false);

  const [drivers, setDrivers] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingDriver, setEditingDriver] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [form, setForm] = useState({ full_name: "", email: "", phone: "", password: "" });

  useEffect(() => {
    if (organization) {
      setBizForm({
        name: organization.name || "",
        business_type: organization.business_type || "distribution",
        currency: organization.currency || "USD",
        unit_label: organization.unit_label || "unit",
        timezone: organization.timezone || "UTC",
      });
    }
  }, [organization]);

  useEffect(() => {
    loadDrivers();
  }, []);

  async function loadDrivers() {
    setIsLoading(true);
    try {
      const { data, error } = await supabase
        .from("driver_accounts")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      setDrivers(data || []);
    } catch (err: any) {
      console.error("Failed to load drivers:", err);
      setMessage("Error loading drivers: " + (err?.message || "Unknown error"));
    } finally {
      setIsLoading(false);
    }
  }

  async function handleSaveBusiness(e: React.FormEvent) {
    e.preventDefault();
    if (!organization?.id) return;
    if (!bizForm.name.trim()) {
      setMessage("Business name is required.");
      return;
    }
    setSavingBiz(true);
    setMessage("");
    try {
      const updated = await updateOrganizationSettings(organization.id, {
        name: bizForm.name.trim(),
        business_type: bizForm.business_type,
        currency: bizForm.currency,
        unit_label: bizForm.unit_label,
        timezone: bizForm.timezone.trim() || "UTC",
      });
      setOrganization(updated);
      setMessage("Business workspace settings updated.");
    } catch (err: any) {
      setMessage("Error: " + (err?.message || "Failed to update business settings."));
    } finally {
      setSavingBiz(false);
    }
  }

  async function clearTodayData() {
    setClearing(true);
    setMessage("");
    try {
      const { error } = await supabase.rpc("admin_clear_today");
      if (error) throw error;
      setMessage("Today's pending data has been cleared successfully.");
      setShowClearConfirm(false);
    } catch (error: any) {
      console.error("Failed to clear today's data:", error);
      setMessage("Error: " + (error?.message || "Failed to clear today's data."));
    } finally {
      setClearing(false);
    }
  }

  function openAdd() {
    setEditingDriver(null);
    setForm({ full_name: "", email: "", phone: "", password: "" });
    setShowForm(true);
    setMessage("");
  }

  function openEdit(driver: any) {
    setEditingDriver(driver);
    setForm({ full_name: driver.full_name, email: driver.email, phone: driver.phone || "", password: "" });
    setShowForm(true);
    setMessage("");
  }

  async function handleSave() {
    const fullName = form.full_name.trim();
    const email = form.email.trim().toLowerCase();
    const phone = form.phone.trim();
    const password = form.password;
    if (!fullName) return setMessage("Name is required.");
    if (!email) return setMessage("Email is required.");
    if (!editingDriver && !password) return setMessage("Password is required for a new driver.");
    if (password && password.length < 8) return setMessage("Password must be at least 8 characters.");
    setSaving(true);
    setMessage("");
    try {
      if (editingDriver) {
        const { error } = await supabase.rpc("admin_update_driver", {
          p_driver_id: editingDriver.id,
          p_full_name: fullName,
          p_email: email,
          p_phone: phone || null,
          p_is_active: editingDriver.is_active ?? true,
        });
        if (error) throw error;
        setMessage("Driver updated successfully.");
        setShowForm(false);
        await loadDrivers();
        return;
      }

      // Create auth user using an ephemeral client so the admin session stays intact
      const ephemeral = createEphemeralClient();
      const { data: signUpData, error: signUpError } = await ephemeral.auth.signUp({
        email,
        password,
        options: { data: { name: fullName, role: "driver" } },
      });
      if (signUpError) throw signUpError;
      const authUserId = signUpData.user?.id;
      if (!authUserId) throw new Error("Failed to create driver auth account.");

      const { error: regError } = await supabase.rpc("admin_register_driver", {
        p_auth_user_id: authUserId,
        p_full_name: fullName,
        p_email: email,
        p_phone: phone || null,
      });
      if (regError) throw regError;

      setMessage("Driver created successfully. They can sign in on the Driver Portal with their email and password.");
      setShowForm(false);
      await loadDrivers();
    } catch (error: any) {
      console.error("Failed to save driver:", error);
      setMessage("Error: " + (error?.message || "Failed to save driver."));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(driver: any) {
    const nextActive = !(driver.is_active ?? true);
    if (!window.confirm(`${nextActive ? "Enable" : "Disable"} driver ${driver.full_name}?`)) return;
    try {
      const { error } = await supabase.rpc("admin_update_driver", {
        p_driver_id: driver.id,
        p_full_name: driver.full_name,
        p_email: driver.email,
        p_phone: driver.phone || null,
        p_is_active: nextActive,
      });
      if (error) throw error;
      setMessage(`Driver ${nextActive ? "enabled" : "disabled"} successfully.`);
      await loadDrivers();
    } catch (error: any) {
      console.error("Failed to toggle driver:", error);
      setMessage("Error: " + (error?.message || "Failed to update driver."));
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <p className="text-gray-500">{t("common_loading")}</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-20">
      <div className="bg-white border-b px-6 py-5 shadow-sm">
        <div className="max-w-6xl mx-auto flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Settings</h1>
            <p className="text-sm text-gray-500 mt-1">
              Configure your business workspace, drivers, and operations.
            </p>
          </div>
          <button
            onClick={openAdd}
            className="px-4 py-2 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-gray-800"
          >
            Add Driver
          </button>
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-6 py-6 space-y-6">
        {message && (
          <div className="rounded-lg border bg-white px-4 py-3 text-sm text-gray-700">
            {message}
          </div>
        )}

        <form onSubmit={handleSaveBusiness} className="bg-white rounded-xl border p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-semibold text-gray-900">Business Workspace</h2>
              <p className="text-sm text-gray-500">
                Branding, currency, product unit, and timezone used across your portals and reports.
              </p>
            </div>
            <button
              type="submit"
              disabled={savingBiz}
              className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-50"
            >
              {savingBiz ? "Saving..." : "Save Workspace"}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            <label className="block">
              <span className="text-sm font-medium text-gray-700">Business Name</span>
              <input
                value={bizForm.name}
                onChange={(e) => setBizForm({ ...bizForm, name: e.target.value })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
                required
              />
            </label>
            <label className="block">
              <span className="text-sm font-medium text-gray-700">Business Type</span>
              <select
                value={bizForm.business_type}
                onChange={(e) => setBizForm({ ...bizForm, business_type: e.target.value })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm bg-white"
              >
                {BUSINESS_TYPES.map((bt) => (
                  <option key={bt.value} value={bt.value}>{bt.label}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-sm font-medium text-gray-700">Currency</span>
              <select
                value={bizForm.currency}
                onChange={(e) => setBizForm({ ...bizForm, currency: e.target.value })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm bg-white"
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-sm font-medium text-gray-700">Product Unit Label</span>
              <select
                value={bizForm.unit_label}
                onChange={(e) => setBizForm({ ...bizForm, unit_label: e.target.value })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm bg-white"
              >
                {UNITS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </label>
            <label className="block md:col-span-2">
              <span className="text-sm font-medium text-gray-700">Timezone (IANA)</span>
              <input
                value={bizForm.timezone}
                onChange={(e) => setBizForm({ ...bizForm, timezone: e.target.value })}
                placeholder="e.g. America/New_York, Asia/Colombo, UTC"
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
          </div>
        </form>

        <WinterThemeControl />

        <section className="bg-white rounded-xl border overflow-hidden">
          <div className="px-5 py-4 border-b flex items-center justify-between">
            <h2 className="font-semibold text-gray-900">Drivers</h2>
          </div>
          {drivers.length === 0 ? (
            <p className="p-6 text-center text-sm text-gray-400">No drivers found. Click Add Driver to invite one.</p>
          ) : (
            <div className="divide-y">
              {drivers.map((driver) => (
                <div key={driver.id} className="px-5 py-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-medium text-gray-900">{driver.full_name}</p>
                      {driver.is_active === false && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">Disabled</span>
                      )}
                    </div>
                    <p className="text-sm text-gray-500">
                      {driver.email}{driver.phone ? ` · ${driver.phone}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button onClick={() => openEdit(driver)} className="px-3 py-2 rounded-lg border text-sm hover:bg-gray-50">
                      Edit
                    </button>
                    <button
                      onClick={() => handleToggleActive(driver)}
                      className="px-3 py-2 rounded-lg border border-red-200 text-red-700 text-sm hover:bg-red-50"
                    >
                      {driver.is_active === false ? "Enable" : "Disable"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-white rounded-xl border p-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-semibold text-gray-900">Clear Today&apos;s Data</h2>
              <p className="text-sm text-gray-500 mt-1">
                Removes today&apos;s pending sessions and truck loads. Blocked once a route has started or completed.
              </p>
            </div>
            <button
              onClick={() => setShowClearConfirm(true)}
              className="px-4 py-2 rounded-lg border border-red-200 text-red-700 text-sm font-medium hover:bg-red-50"
            >
              Clear Today
            </button>
          </div>
        </section>
      </div>

      {showForm && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl border shadow-xl w-full max-w-lg p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-lg font-semibold text-gray-900">{editingDriver ? "Edit Driver" : "Add Driver"}</h2>
              <button onClick={() => setShowForm(false)} className="text-gray-400 hover:text-gray-700">×</button>
            </div>
            <div className="space-y-4">
              <label className="block">
                <span className="text-sm text-gray-700">Full name</span>
                <input
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                  className="mt-1 w-full rounded-lg border px-3 py-2"
                />
              </label>
              <label className="block">
                <span className="text-sm text-gray-700">Email</span>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="mt-1 w-full rounded-lg border px-3 py-2"
                />
              </label>
              <label className="block">
                <span className="text-sm text-gray-700">Phone</span>
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="mt-1 w-full rounded-lg border px-3 py-2"
                />
              </label>
              {!editingDriver && (
                <label className="block">
                  <span className="text-sm text-gray-700">Initial Password (8+ chars)</span>
                  <input
                    type="password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    className="mt-1 w-full rounded-lg border px-3 py-2"
                  />
                </label>
              )}
            </div>
            <div className="flex justify-end gap-2 mt-6">
              <button onClick={() => setShowForm(false)} className="px-4 py-2 rounded-lg border text-sm hover:bg-gray-50">
                Cancel
              </button>
              <button
                onClick={handleSave}
                disabled={saving}
                className="px-4 py-2 rounded-lg bg-gray-900 text-white text-sm font-medium disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showClearConfirm && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl border shadow-xl w-full max-w-md p-6">
            <h2 className="text-lg font-semibold text-gray-900">Clear today&apos;s data?</h2>
            <p className="text-sm text-gray-500 mt-2">
              Pending route sessions and pending truck loads for today will be removed. This cannot run after a route has started or completed.
            </p>
            <div className="flex justify-end gap-2 mt-6">
              <button
                onClick={() => setShowClearConfirm(false)}
                disabled={clearing}
                className="px-4 py-2 rounded-lg border text-sm hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={clearTodayData}
                disabled={clearing}
                className="px-4 py-2 rounded-lg bg-red-700 text-white text-sm font-medium disabled:opacity-50"
              >
                {clearing ? "Clearing..." : "Yes, Clear Today"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
