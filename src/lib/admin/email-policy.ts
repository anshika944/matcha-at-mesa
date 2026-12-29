/**
 * Which email addresses may be INVITED as admins. This is the single place the domain list lives.
 *
 * It never grants access: a person can use the dashboard only if they hold a Supabase Auth identity AND a row in
 * admin_users, which only the invitation script (run by the owner with the service key) creates.
 * M7: the same domain rule is now ALSO enforced on the server at sign-in, at the emailed-link callback and on the set-password
 * step (isAdminAccountEmail), as a second lock behind admin_users. It can only narrow access, never widen it.
 */
export const ALLOWED_ADMIN_EMAIL_DOMAINS: readonly string[] = ["mesaschool.co"];

const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;

/**
 * The domains an existing admin ACCOUNT may sign in with. Always mesaschool.co. The one extra, local.test, is accepted only when the app
 * is pointed at the local test backend (a 127.0.0.1 or localhost Supabase url), so it can never be switched on in a real deployment.
 */
export function allowedAccountDomains(env: Record<string, string | undefined> = process.env): readonly string[] {
  let host = "";
  try { host = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname; } catch { /* no url: strict list */ }
  return host === "127.0.0.1" || host === "localhost" ? [...ALLOWED_ADMIN_EMAIL_DOMAINS, "local.test"] : ALLOWED_ADMIN_EMAIL_DOMAINS;
}

export type EmailCheck = { ok: true; email: string } | { ok: false; reason: string };

export function checkAdminInviteEmail(raw: unknown, allowed: readonly string[] = ALLOWED_ADMIN_EMAIL_DOMAINS): EmailCheck {
  if (typeof raw !== "string") return { ok: false, reason: "Email is required." };
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > 254) return { ok: false, reason: "Email is missing or too long." };
  const parts = email.split("@");
  if (parts.length !== 2) return { ok: false, reason: "Email must contain exactly one @." };
  const [local, domain] = parts;
  if (!LOCAL_PART.test(local) || local.includes("..")) return { ok: false, reason: "The part before @ is not a valid mailbox name." };
  // Exact match only: no subdomains (x.mesaschool.co) and no look-alikes (mesaschool.co.evil.com, evilmesaschool.co).
  if (!allowed.includes(domain)) return { ok: false, reason: `Admins can only be invited at: ${allowed.map((d) => "@" + d).join(", ")}.` };
  return { ok: true, email };
}

/** Server-side gate for a signed-in or signing-in account. Fails closed on anything that is not a plain address on an allowed domain. */
export function isAdminAccountEmail(raw: unknown, env: Record<string, string | undefined> = process.env): boolean {
  return checkAdminInviteEmail(raw, allowedAccountDomains(env)).ok;
}
