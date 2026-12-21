import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Session refresh + a convenience redirect for /admin/*. This is NOT the security boundary:
 * every admin page and action re-verifies the user and their admin_users row on the server (requireAdmin),
 * and the database enforces RLS regardless.
 */
export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return new NextResponse("Admin is not configured.", { status: 503 });

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const { data: { user } } = await supabase.auth.getUser(); // validates the token with Supabase Auth
  if (!user && request.nextUrl.pathname !== "/admin/login" && request.nextUrl.pathname !== "/admin/auth/callback") {
    const login = request.nextUrl.clone();
    login.pathname = "/admin/login";
    login.search = "";
    return NextResponse.redirect(login);
  }
  response.headers.set("Cache-Control", "no-store");
  return response;
}

// Only admin routes: public newsletter pages stay static and never touch this.
export const config = { matcher: ["/admin/:path*"] };
