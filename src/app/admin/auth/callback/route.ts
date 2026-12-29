import { NextResponse, type NextRequest } from "next/server";
import { isLinkType } from "@/lib/admin/password-policy";
import { confirmPageHtml, sameOrigin, usableLink } from "@/lib/admin/callback";
import { isAdminAccountEmail } from "@/lib/admin/email-policy";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Landing point for the emailed invitation / password-reset link. Supabase's email template must point here:
 *   {{ .SiteURL }}/admin/auth/callback?token_hash={{ .TokenHash }}&type=recovery
 * L7: GET only shows a "Continue" page and never touches the token (mail scanners and link previews fetch with GET and would use
 * the one-time token up). The token is exchanged when the person presses the button, which POSTs back here.
 * M7: after the exchange the account's email must be on the allowed domain, otherwise the session is dropped.
 * Open redirects are impossible: the destination is fixed. Nothing is logged.
 */
const login = (origin: string, q: string) => NextResponse.redirect(new URL(`/admin/login?error=${q}`, origin), 303);
/** The origin the visitor actually used (host header, or the proxy's forwarded host), so redirects never jump to another host name. */
const originOf = (request: NextRequest) => {
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(",")[0].trim();
  const proto = (request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "")).split(",")[0].trim();
  return host && /^[A-Za-z0-9.:-]+$/.test(host) && /^https?$/.test(proto) ? `${proto}://${host}` : request.nextUrl.origin;
};
const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const link = { tokenHash: p.get("token_hash") ?? undefined, type: p.get("type") ?? undefined, code: p.get("code") ?? undefined };
  if (!usableLink(link)) return login(originOf(request), "link");
  return new NextResponse(confirmPageHtml(link), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", ...noStore } });
}

export async function POST(request: NextRequest) {
  const origin = originOf(request);
  if (!sameOrigin(request.headers)) return new NextResponse("Forbidden", { status: 403, headers: noStore });
  const form = await request.formData().catch(() => null);
  const str = (k: string) => { const v = form?.get(k); return typeof v === "string" ? v : undefined; };
  const link = { tokenHash: str("token_hash"), type: str("type"), code: str("code") };
  if (!usableLink(link)) return login(origin, "link");
  const sb = await createSupabaseServerClient();
  try {
    let error: unknown;
    if (link.tokenHash && isLinkType(link.type)) ({ error } = await sb.auth.verifyOtp({ type: link.type, token_hash: link.tokenHash }));
    else if (link.code) ({ error } = await sb.auth.exchangeCodeForSession(link.code));
    else return login(origin, "link");
    if (error) return login(origin, "link");
    const { data: { user } } = await sb.auth.getUser();
    if (!user || !isAdminAccountEmail(user.email)) { await sb.auth.signOut(); return login(origin, "forbidden"); }
  } catch { return login(origin, "link"); }
  return NextResponse.redirect(new URL("/admin/set-password", origin), 303);
}
