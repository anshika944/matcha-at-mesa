import { NextResponse, type NextRequest } from "next/server";
import { lookupAdmin } from "@/lib/admin/auth";
import { isLinkType } from "@/lib/admin/link-types";
import { confirmPageHtml, sameOrigin, usableLink } from "@/lib/admin/callback";
import { isAdminAccountEmail } from "@/lib/admin/email-policy";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Landing point for the emailed sign-in link. Supabase's "Magic Link" email template should point here:
 *   {{ .SiteURL }}/admin/auth/callback?token_hash={{ .TokenHash }}&type=email
 * The default template also works (it arrives with ?code=), but only in the browser that asked for the link.
 * L7: GET only shows a "Continue" page and never touches the token (mail scanners and link previews fetch with GET and would use
 * the one-time token up). The token is exchanged when the person presses the button, which POSTs back here.
 * M7: after the exchange the account's email must be on the allowed domain AND have an admin_users row, otherwise the session is dropped.
 * Open redirects are impossible: the destination is fixed. Nothing is logged.
 */
const login = (origin: string, q: string) => NextResponse.redirect(new URL(`/admin/login?error=${q}`, origin), 303);
/** The origin the visitor actually used (host header, or the proxy's forwarded host), so redirects never jump to another host name. */
const originOf = (request: NextRequest) => {
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(",")[0].trim();
  const proto = (request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "")).split(",")[0].trim();
  return host && /^[A-Za-z0-9.:-]+$/.test(host) && /^https?$/.test(proto) ? `${proto}://${host}` : request.nextUrl.origin;
};
// "same-origin", not "no-referrer": with no-referrer a browser may send "Origin: null" on the button's POST, which sameOrigin() refuses.
// The address (which holds the token) still never reaches another site.
const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "same-origin" };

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
    if (!user || !isAdminAccountEmail(user.email) || !(await lookupAdmin(sb))) { await sb.auth.signOut(); return login(origin, "forbidden"); }
  } catch { return login(origin, "link"); }
  return NextResponse.redirect(new URL("/admin", origin), 303);
}
