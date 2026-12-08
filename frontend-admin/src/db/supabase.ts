/// <reference types="vite/client" />

import { createClient } from "@supabase/supabase-js";
import type { Organization } from "../store/useStore";

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || "";
export const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || "";

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    "Missing Supabase environment variables. Please check your .env.local file."
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
  },
});

export function createEphemeralClient() {
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

// Login with email and password
export async function loginUser(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) throw error;
  return data;
}

// Sign up new business owner
export async function signUpUser(email: string, password: string, fullName: string) {
  const redirectTo =
    typeof window !== "undefined" ? `${window.location.origin}/login` : undefined;

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { name: fullName },
      emailRedirectTo: redirectTo,
    },
  });

  if (error) throw error;
  return data;
}

export interface UserContext {
  role: "admin" | "driver" | null;
  organization: Organization | null;
  needsOnboarding: boolean;
}

// Get current user role + organization
export async function getUserContext(userId: string): Promise<UserContext> {
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("role, organization_id")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    console.error("Failed to get user profile:", error);
    return { role: null, organization: null, needsOnboarding: false };
  }

  if (!profile || !profile.organization_id) {
    return { role: null, organization: null, needsOnboarding: true };
  }

  const { data: org, error: orgError } = await supabase
    .from("organizations")
    .select("*")
    .eq("id", profile.organization_id)
    .maybeSingle();

  if (orgError) {
    console.error("Failed to load organization:", orgError);
  }

  return {
    role: (profile.role as "admin" | "driver") ?? null,
    organization: (org as Organization) ?? null,
    needsOnboarding: !org,
  };
}

// Get current user role (legacy helper)
export async function getUserRole(userId: string) {
  const ctx = await getUserContext(userId);
  return ctx.role;
}

export async function createOrganizationWorkspace(params: {
  businessName: string;
  businessType: string;
  currency: string;
  unitLabel: string;
  timezone: string;
  ownerName?: string;
}): Promise<Organization> {
  const { data, error } = await supabase.rpc("create_organization_workspace", {
    p_business_name: params.businessName,
    p_business_type: params.businessType,
    p_currency: params.currency,
    p_unit_label: params.unitLabel,
    p_timezone: params.timezone,
    p_owner_name: params.ownerName || null,
  });

  if (error) throw error;
  return data as Organization;
}

export async function updateOrganizationSettings(
  organizationId: string,
  updates: Partial<Pick<Organization, "name" | "business_type" | "currency" | "unit_label" | "timezone">>
): Promise<Organization> {
  const { data, error } = await supabase
    .from("organizations")
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq("id", organizationId)
    .select("*")
    .single();

  if (error) throw error;
  return data as Organization;
}

// Logout current user
export async function logoutUser() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

// Get current session
export async function getCurrentSession() {
  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();

  if (error) throw error;
  return session;
}

// Subscribe to auth state changes
export function onAuthStateChange(callback: (session: any) => void) {
  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((_event, session) => {
    callback(session);
  });

  return subscription;
}

// Send password reset email
export async function resetPassword(email: string) {
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/reset-password`,
  });

  if (error) throw error;
}
