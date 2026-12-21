import { NextResponse, type NextRequest } from "next/server";
import { isLinkType } from "@/lib/admin/password-policy";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Landing point for the emailed invitation / password-reset link. Supabase's email template must point here:
 *   {{ .SiteURL }}/admin/auth/callback?token_hash={{ .TokenHash }}&type=recovery
 * The token is exchanged for a session cookie and the browser is sent on with a clean URL. Nothing is logged.
 * Open redirects are impossible: the destination is fixed.
 */
export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const fail = () => NextResponse.redirect(new URL("/admin/login?error=link", request.nextUrl.origin));
  const sb = await createSupabaseServerClient();
  try {
    const hash = p.get("token_hash"), type = p.get("type"), code = p.get("code");
    let error: unknown;
    if (hash && isLinkType(type)) ({ error } = await sb.auth.verifyOtp({ type, token_hash: hash }));
    else if (code) ({ error } = await sb.auth.exchangeCodeForSession(code));
    else return fail();
    if (error) return fail();
  } catch { return fail(); }
  return NextResponse.redirect(new URL("/admin/set-password", request.nextUrl.origin));
}
