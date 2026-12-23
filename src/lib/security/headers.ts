/**
 * M5 + L6: security response headers and the pinned image host. No imports, so next.config.ts and plain node tests can both load it.
 *
 * CSP trade-off (decided, not overlooked): a nonce-based CSP makes every page dynamic, including the public newsletter pages that are
 * static today, and Next's own inline bootstrap scripts need either a nonce or 'unsafe-inline'. This policy therefore keeps
 * 'unsafe-inline' for scripts and styles and locks down everything else (no framing, no plugins, no foreign base or form targets,
 * connections and images only to this site and the one configured Supabase project). Moving to nonces is a later, separate change.
 */
export type SecurityEnv = { NODE_ENV?: string; NEXT_PUBLIC_SUPABASE_URL?: string };

function origin(url: string | undefined): URL | null {
  if (!url) return null;
  try { return new URL(url); } catch { return null; }
}

/** The one Supabase origin this build is pinned to (null when the env var is missing or not a URL). */
export function supabaseOrigin(env: SecurityEnv): string | null {
  const u = origin(env.NEXT_PUBLIC_SUPABASE_URL);
  return u && (u.protocol === "https:" || u.protocol === "http:") ? u.origin : null;
}

export function buildCsp(env: SecurityEnv): string {
  const dev = env.NODE_ENV === "development";
  const sb = supabaseOrigin(env);
  const wss = sb ? sb.replace(/^http/, "ws") : null;
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...(sb ? [sb] : [])],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ...(sb ? [sb] : []), ...(wss ? [wss] : []), ...(dev ? ["ws:", "http://127.0.0.1:*"] : [])],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    "frame-src": ["'none'"],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`);
  // Only for a real deployment (https Supabase). A local production build talks to an http 127.0.0.1 backend, which this would break.
  if (env.NODE_ENV === "production" && sb?.startsWith("https:")) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

export function securityHeaders(env: SecurityEnv): { key: string; value: string }[] {
  const h = [
    { key: "Content-Security-Policy", value: buildCsp(env) },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ];
  if (env.NODE_ENV === "production") h.push({ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" });
  return h;
}

/** L6: image host pinned to the configured Supabase project instead of every *.supabase.co project. */
export function imageRemotePatterns(env: SecurityEnv): { protocol: "https" | "http"; hostname: string; port?: string; pathname: string }[] {
  const u = origin(env.NEXT_PUBLIC_SUPABASE_URL);
  if (!u) return [];
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol === "http:" && !local) return [];   // plain http is only ever accepted for the local test backend
  return [{ protocol: u.protocol === "https:" ? "https" : "http", hostname: u.hostname, ...(u.port ? { port: u.port } : {}), pathname: "/storage/v1/object/public/**" }];
}
