/**
 * Which email addresses may be INVITED as admins. This is the single place the domain list lives.
 *
 * It is an eligibility filter for invitations only. It never grants access: a person can use the dashboard only if
 * they hold a Supabase Auth identity AND a row in admin_users, which only the invitation script (run by the owner
 * with the service key) creates. Nothing in the login or authorisation path imports this file, on purpose.
 */
export const ALLOWED_ADMIN_EMAIL_DOMAINS: readonly string[] = ["mesaschool.co"];

const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;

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
