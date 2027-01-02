"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { z } from "zod";
import { isAdminAccountEmail } from "@/lib/admin/email-policy";
import { loginThrottle, clientKey } from "@/lib/admin/login-throttle";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const address = z.string().trim().toLowerCase().email().max(254);
export type LoginState = { error?: string; sentTo?: string } | undefined;

/**
 * Emails a one-time Supabase sign-in link. There are no passwords. The answer is the same whether or not the address has an account
 * (no account probing); the real reason is logged as a code, without the address. The link itself is handled by /admin/auth/callback.
 */
export async function sendSignInLink(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = address.safeParse(formData.get("email"));
  if (!parsed.success) return { error: "Enter a valid email address." };
  const email = parsed.data, client = clientKey(await headers());
  const gate = loginThrottle.check(email, client);
  if (!gate.allowed) return { error: `Too many sign-in requests. Try again in ${Math.ceil(gate.retryAfterSeconds / 60)} minute(s).` };
  loginThrottle.record(email, client);                                // every request counts: each one can send an email
  if (!isAdminAccountEmail(email)) return { sentTo: email };          // M7: another domain is never passed on to Auth

  const site = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "");
  const sb = await createSupabaseServerClient();
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, ...(site ? { emailRedirectTo: `${site}/admin/auth/callback` } : {}) } });
  if (error) {
    console.error("sign-in link not sent:", error.code ?? error.name, error.status ?? "");
    if (!error.status) return { error: "Sign-in is temporarily unavailable. Please try again." };   // Auth could not be reached at all
  }
  return { sentTo: email };
}

export async function signOut() {
  const sb = await createSupabaseServerClient();
  await sb.auth.signOut();
  redirect("/admin/login");
}
