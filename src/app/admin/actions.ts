"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { lookupAdmin } from "@/lib/admin/auth";
import { checkNewPassword } from "@/lib/admin/password-policy";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const credentials = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) });
export type LoginState = { error?: string } | undefined;

export async function signIn(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = credentials.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: "Enter a valid email and password." };

  const sb = await createSupabaseServerClient();
  const { error } = await sb.auth.signInWithPassword(parsed.data);
  if (error) return { error: "Invalid email or password." };        // same message for every failure: no account probing

  let profile: Awaited<ReturnType<typeof lookupAdmin>>;
  try { profile = await lookupAdmin(sb); } catch { await sb.auth.signOut(); return { error: "Sign-in is temporarily unavailable. Please try again." }; }
  if (!profile) {                                                    // valid Supabase account, but not an authorised admin
    await sb.auth.signOut();
    return { error: "This account is not authorised for the admin area." };
  }
  redirect("/admin");
}

export type SetPasswordState = { error?: string } | undefined;

/** Sets the password for the user signed in via the emailed link. Requires a session AND an admin_users row. */
export async function setPassword(_prev: SetPasswordState, formData: FormData): Promise<SetPasswordState> {
  const problem = checkNewPassword(formData.get("password"), formData.get("confirm"));
  if (problem) return { error: problem };
  const sb = await createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) redirect("/admin/login?error=link");
  let profile: Awaited<ReturnType<typeof lookupAdmin>>;
  try { profile = await lookupAdmin(sb); } catch { return { error: "Could not verify admin access. Please try again." }; }
  if (!profile) { await sb.auth.signOut(); redirect("/admin/login?error=forbidden"); }
  const { error } = await sb.auth.updateUser({ password: String(formData.get("password")) });
  if (error) return { error: "That password could not be saved. Try a longer or less common one." };
  redirect("/admin");
}

export async function signOut() {
  const sb = await createSupabaseServerClient();
  await sb.auth.signOut();
  redirect("/admin/login");
}
