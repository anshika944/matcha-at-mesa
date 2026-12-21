import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type AdminProfile = { id: string; name: string; email: string; role: "admin" | "editor"; slack_user_id: string | null };

/** The signed-in user's admin_users row (RLS lets a user read only their own). null = not an admin. */
export async function lookupAdmin(sb: SupabaseClient): Promise<AdminProfile | null> {
  const { data: { user } } = await sb.auth.getUser(); // verified with the Auth server, not just decoded from the cookie
  if (!user) return null;
  const { data, error } = await sb.from("admin_users").select("id,name,email,role,slack_user_id").eq("auth_user_id", user.id).maybeSingle();
  // A database failure is not "you are not an admin": surface it (the admin error page) instead of silently signing the user out.
  if (error) throw new Error("Could not verify admin access.");
  return (data as AdminProfile | null) ?? null;
}

/** Use at the top of EVERY admin page, route handler and server action. */
export async function requireAdmin() {
  const sb = await createSupabaseServerClient();
  const admin = await lookupAdmin(sb);
  if (!admin) redirect("/admin/login?error=forbidden");
  return { sb, admin };
}

/** Approve / publish / settings: full admins only. (The database enforces the same rule independently.) */
export async function requireFullAdmin() {
  const ctx = await requireAdmin();
  if (ctx.admin.role !== "admin") redirect("/admin?error=needs-admin");
  return ctx;
}
