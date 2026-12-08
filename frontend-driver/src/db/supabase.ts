import { createClient } from "@supabase/supabase-js";
import type { Organization } from "../store/useStore";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || "";
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || "";
const placeholderPattern = /your-project|your-anon|REPLACE_WITH/;

if (
  !supabaseUrl ||
  !supabaseAnonKey ||
  placeholderPattern.test(supabaseUrl) ||
  placeholderPattern.test(supabaseAnonKey)
) {
  throw new Error(
    "Missing or placeholder Supabase environment variables. " +
      "Update frontend-driver/.env.local with your Supabase project URL and anon key."
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

// Login with email and password
export async function loginUser(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  if (error) throw error;
  return data;
}

export async function getUserContext(userId: string): Promise<{
  role: "admin" | "driver" | null;
  organization: Organization | null;
}> {
  const { data: profile } = await supabase
    .from("profiles")
    .select("role, organization_id")
    .eq("id", userId)
    .maybeSingle();

  if (!profile?.organization_id) {
    return { role: (profile?.role as "admin" | "driver") ?? null, organization: null };
  }

  const { data: org } = await supabase
    .from("organizations")
    .select("*")
    .eq("id", profile.organization_id)
    .maybeSingle();

  return {
    role: (profile.role as "admin" | "driver") ?? null,
    organization: (org as Organization) ?? null,
  };
}

// Get current user role
export async function getUserRole(userId: string) {
  const { data } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .single();
  return data?.role;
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
  } = await supabase.auth.getSession();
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
