import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { publishableKey, supabaseUrl } from "./env";

/** Server client acting AS THE SIGNED-IN USER (reads the session cookie). RLS applies. */
export async function createSupabaseServerClient() {
  const store = await cookies();
  return createServerClient(supabaseUrl(), publishableKey(), {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try { list.forEach(({ name, value, options }) => store.set(name, value, options)); }
        catch { /* called from a Server Component: the proxy refreshes the session instead */ }
      },
    },
  });
}

/** Cookie-less anonymous client for public reads — keeps published pages statically cacheable. */
export function createSupabasePublicClient() {
  return createClient(supabaseUrl(), publishableKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}
