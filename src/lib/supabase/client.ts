"use client";

import { createBrowserClient } from "@supabase/ssr";
import { publishableKey, supabaseUrl } from "./env";

/** Browser client — publishable key only; every query is constrained by RLS. */
export function createSupabaseBrowserClient() {
  return createBrowserClient(supabaseUrl(), publishableKey());
}
