import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  createOrganizationWorkspace,
  getUserContext,
  loginUser,
  resetPassword,
  signUpUser,
} from "../db/supabase";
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

export default function AdminLogin() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [businessType, setBusinessType] = useState("distribution");
  const [currency, setCurrency] = useState("USD");
  const [unitLabel, setUnitLabel] = useState("unit");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  const navigate = useNavigate();
  const { setSession, setUserRole, setOrganization, setNeedsOnboarding } = useAuthStore();

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !password) return;

    setIsLoading(true);
    setError("");
    setMessage("");

    try {
      const result = await loginUser(email, password);
      setSession(result.session);

      if (result.session?.user?.id) {
        const ctx = await getUserContext(result.session.user.id);
        setUserRole(ctx.role);
        setOrganization(ctx.organization);
        setNeedsOnboarding(ctx.needsOnboarding);

        if (ctx.needsOnboarding) {
          navigate("/onboarding");
          return;
        }
      }

      navigate("/admin/dashboard");
    } catch (err: any) {
      console.error("LOGIN ERROR:", err);
      setError(err?.message || "Login failed.");
    } finally {
      setIsLoading(false);
    }
  }

  async function handleSignUp(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !password || !businessName.trim()) {
      setError("Business name, email, and password are required.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }

    setIsLoading(true);
    setError("");
    setMessage("");

    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const result = await signUpUser(email.trim(), password, fullName.trim());

      if (result.session) {
        setSession(result.session);
        const org = await createOrganizationWorkspace({
          businessName: businessName.trim(),
          businessType,
          currency,
          unitLabel,
          timezone,
          ownerName: fullName.trim() || undefined,
        });
        setUserRole("admin");
        setOrganization(org);
        setNeedsOnboarding(false);
        navigate("/admin/dashboard");
      } else {
        setMessage(
          "Account created! Please check your email to confirm your address, then sign in to finish setting up your workspace."
        );
        setMode("signin");
      }
    } catch (err: any) {
      console.error("SIGNUP ERROR:", err);
      setError(err?.message || "Failed to create account.");
    } finally {
      setIsLoading(false);
    }
  }

  async function handleForgotPassword() {
    if (!email) {
      setError("Enter your email address first.");
      return;
    }

    setIsResetting(true);
    setError("");
    setMessage("");

    try {
      await resetPassword(email);
      setMessage("If an account exists with this email, a password reset link has been sent.");
    } catch (err: any) {
      setError(err.message || "Failed to send password reset email.");
    } finally {
      setIsResetting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-slate-900 to-slate-800 px-4 py-8">
      <div className="bg-white rounded-2xl p-8 shadow-2xl w-full max-w-md">
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-slate-900 text-white font-bold text-xl mb-3">
            DF
          </div>
          <h1 className="text-3xl font-bold text-slate-900">DistroFlow</h1>
          <p className="text-slate-500 text-sm mt-1">
            Route Sales &amp; Field Distribution SaaS
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl mb-6">
          <button
            type="button"
            onClick={() => { setMode("signin"); setError(""); setMessage(""); }}
            className={`py-2 text-sm font-semibold rounded-lg transition-colors ${
              mode === "signin" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => { setMode("signup"); setError(""); setMessage(""); }}
            className={`py-2 text-sm font-semibold rounded-lg transition-colors ${
              mode === "signup" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Create Business
          </button>
        </div>

        {mode === "signin" ? (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@yourbusiness.com"
                className="w-full h-11 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full h-11 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
              />
            </div>

            {message && (
              <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-green-700 text-sm">
                {message}
              </div>
            )}

            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-red-700 text-sm">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading || !email || !password}
              className="w-full bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold py-3 rounded-lg transition-colors"
            >
              {isLoading ? "Signing in..." : "Sign In"}
            </button>

            <button
              type="button"
              onClick={handleForgotPassword}
              disabled={isResetting}
              className="w-full text-sm text-slate-600 hover:text-slate-900 font-medium py-1 transition-colors"
            >
              {isResetting ? "Sending reset email..." : "Forgot Password?"}
            </button>
          </form>
        ) : (
          <form onSubmit={handleSignUp} className="space-y-3.5">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Business Name *</label>
              <input
                type="text"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="e.g. Sunrise Wholesale Co."
                className="w-full h-10 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Industry / Business Type</label>
              <select
                value={businessType}
                onChange={(e) => setBusinessType(e.target.value)}
                className="w-full h-10 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500 bg-white text-sm"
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
                  className="w-full h-10 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500 bg-white text-sm"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">Unit Label</label>
                <select
                  value={unitLabel}
                  onChange={(e) => setUnitLabel(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500 bg-white text-sm"
                >
                  {UNITS.map((u) => (
                    <option key={u} value={u}>{u}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Your Name</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Jane Doe"
                className="w-full h-10 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Work Email *</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@yourbusiness.com"
                className="w-full h-10 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">Password (8+ chars) *</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full h-10 px-3 border border-slate-300 rounded-lg focus:outline-none focus:border-slate-500"
                required
              />
            </div>

            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-red-700 text-sm">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="w-full bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold py-3 rounded-lg transition-colors"
            >
              {isLoading ? "Creating workspace..." : "Create Business Workspace"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
