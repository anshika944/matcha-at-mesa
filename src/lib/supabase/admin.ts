import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabaseUrl } from "./env";

function secretKey() {
  const v = process.env.SUPABASE_SECRET_KEY;
  if (!v) throw new Error("SUPABASE_SECRET_KEY is not set");
  if (!v.startsWith("sb_secret_") && v.split(".").length !== 3) throw new Error("SUPABASE_SECRET_KEY does not look like a secret key");
  return v;
}

/**
 * SERVICE-ROLE client. Bypasses RLS. Import only from server code that has already
 * verified who is calling (ingest endpoints, seed import, Slack workflow). Never from a component.
 */
export function createSupabaseServiceClient() {
  return createClient(supabaseUrl(), secretKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}
