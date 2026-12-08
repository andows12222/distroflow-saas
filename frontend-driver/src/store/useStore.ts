import { create } from "zustand";
import { Session } from "@supabase/supabase-js";

export interface Organization {
  id: string;
  name: string;
  slug: string | null;
  business_type: string;
  currency: string;
  unit_label: string;
  timezone: string;
  logo_url: string | null;
  winter_theme_enabled: boolean;
  plan: string;
}

interface AuthStore {
  session: Session | null;
  userRole: "admin" | "driver" | null;
  organization: Organization | null;
  isLoading: boolean;
  setSession: (session: Session | null) => void;
  setUserRole: (role: "admin" | "driver" | null) => void;
  setOrganization: (organization: Organization | null) => void;
  setIsLoading: (loading: boolean) => void;
}

export const useAuthStore = create<AuthStore>((set) => ({
  session: null,
  userRole: null,
  organization: null,
  isLoading: true,
  setSession: (session) => set({ session }),
  setUserRole: (role) => set({ userRole: role }),
  setOrganization: (organization) => set({ organization }),
  setIsLoading: (loading) => set({ isLoading: loading }),
}));

interface DriverStore {
  currentSessionId: number | null;
  setCurrentSessionId: (id: number | null) => void;
  offline: boolean;
  setOffline: (offline: boolean) => void;
}

export const useDriverStore = create<DriverStore>((set) => ({
  currentSessionId: null,
  setCurrentSessionId: (id) => set({ currentSessionId: id }),
  offline: false,
  setOffline: (offline) => set({ offline }),
}));

interface AdminStore {
  selectedShopId: string | null;
  selectedProductId: string | null;
  setSelectedShopId: (id: string | null) => void;
  setSelectedProductId: (id: string | null) => void;
}

export const useAdminStore = create<AdminStore>((set) => ({
  selectedShopId: null,
  selectedProductId: null,
  setSelectedShopId: (id) => set({ selectedShopId: id }),
  setSelectedProductId: (id) => set({ selectedProductId: id }),
}));
