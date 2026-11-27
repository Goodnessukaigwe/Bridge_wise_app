import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Server-only database client with the secret (service_role) key. It bypasses
 * row-level security, so every query here must filter by the signed-in
 * account itself. Never import this from client code.
 */
let admin: SupabaseClient | null = null;

function config() {
  const url = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
  const key = process.env.SUPABASE_SECRET_KEY?.trim();
  return url && key ? { url, key } : null;
}

export function dbConfigured(): boolean {
  return config() !== null;
}

export function getAdmin(): SupabaseClient {
  const c = config();
  if (!c) throw new Error("SUPABASE_URL / SUPABASE_SECRET_KEY missing");
  admin ??= createClient(c.url, c.key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return admin;
}
