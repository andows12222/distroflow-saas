import { useEffect, useState } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { getCurrentSession, getUserContext, onAuthStateChange } from "./db/supabase";
import { db } from "./db/localDb";
import { useAuthStore } from "./store/useStore";
import { useSync } from "./hooks/useSync";
import DriverLogin from "./pages/DriverLogin";
import DriverDashboard from "./pages/DriverDashboard";
import SaleEntry from "./pages/SaleEntry";
import ExpenseEntry from "./pages/ExpenseEntry";
import DaySummary from "./pages/DaySummary";
import DriverOutstandingPage from "./pages/DriverOutstandingPage";
import DriverAddLead from "./pages/DriverAddLead";
import FallingSnow from "./components/FallingSnow";
import { supabase } from "./db/supabase";

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { session, isLoading } = useAuthStore();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <p className="text-gray-500">Loading...</p>
      </div>
    );
  }

  if (!session) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}

function App() {
  const [winterTheme, setWinterTheme] = useState(false);
  const { session, organization, setSession, setUserRole, setOrganization, isLoading, setIsLoading } = useAuthStore();

  // Setup sync engine
  useSync();

  // Initialize auth state
  useEffect(() => {
    async function initAuth() {
      try {
        const session = await getCurrentSession();
        if (session) {
          setSession(session);
        }
      } catch (err) {
        console.error("Failed to get current session:", err);
      } finally {
        setIsLoading(false);
      }
    }

    initAuth();

    // Subscribe to auth changes
    const subscription = onAuthStateChange((session) => {
      setSession(session);
    });

    return () => {
      subscription?.unsubscribe();
    };
  }, [setSession, setIsLoading]);

  useEffect(() => {
    let mounted = true;
    async function loadContext() {
      if (!session?.user?.id) {
        setUserRole(null);
        setOrganization(null);
        return;
      }
      try {
        const ctx = await getUserContext(session.user.id);
        if (!mounted) return;
        setUserRole(ctx.role);
        setOrganization(ctx.organization);

        const prevOrgId = localStorage.getItem("driver_last_org_id");
        if (ctx.organization?.id && prevOrgId && prevOrgId !== ctx.organization.id) {
          await db.delete();
          await db.open();
        }
        if (ctx.organization?.id) {
          localStorage.setItem("driver_last_org_id", ctx.organization.id);
        }
      } catch (err) {
        console.error("Failed to load driver organization context:", err);
      }
    }
    void loadContext();
    return () => { mounted = false; };
  }, [session?.user?.id, setUserRole, setOrganization]);

  useEffect(() => {
    if (!organization?.id) {
      setWinterTheme(false);
      return;
    }
    let active = true;
    const load = async () => {
      const { data } = await supabase
        .from("app_settings")
        .select("value")
        .eq("organization_id", organization.id)
        .eq("key", "winter_theme_enabled")
        .maybeSingle();
      if (active) setWinterTheme(data?.value === true);
    };
    void load();
    const channel = supabase
      .channel(`winter-theme-${organization.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "app_settings", filter: `organization_id=eq.${organization.id}` },
        (payload) => {
          const row = payload.new as { key?: string; value?: unknown };
          if (row?.key === "winter_theme_enabled" && typeof row?.value === "boolean") {
            setWinterTheme(row.value);
          }
        }
      )
      .subscribe();
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [organization?.id]);

  useEffect(() => { document.documentElement.classList.toggle("winter-theme", winterTheme); }, [winterTheme]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <p className="text-gray-500">Initializing...</p>
      </div>
    );
  }

  return (
    <>
      <FallingSnow />
      <Routes>
      <Route path="/" element={<DriverLogin />} />
      <Route
        path="/driver/dashboard"
        element={
          <ProtectedRoute>
            <DriverDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/driver/shop/:shopId"
        element={
          <ProtectedRoute>
            <SaleEntry />
          </ProtectedRoute>
        }
      />
      <Route
        path="/driver/expense"
        element={
          <ProtectedRoute>
            <ExpenseEntry />
          </ProtectedRoute>
        }
      />
      <Route
        path="/driver/summary"
        element={
          <ProtectedRoute>
            <DaySummary />
          </ProtectedRoute>
        }
      />
      <Route
        path="/driver/outstanding"
        element={
          <ProtectedRoute>
            <DriverOutstandingPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/driver/add-lead"
        element={
          <ProtectedRoute>
            <DriverAddLead />
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}

export default App;
