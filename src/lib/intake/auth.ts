import { timingSafeEqual } from "node:crypto";

/**
 * Bearer check for the routine hand-off. INTAKE_SECRET is its OWN secret: it is never CRON_SECRET and never a Slack token.
 * Fails closed: no secret, a short secret, or a secret equal to CRON_SECRET means nobody is authorised.
 */
export function intakeAuthorised(authorization: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  const secret = env.INTAKE_SECRET;
  if (!secret || secret.length < 32 || secret === env.CRON_SECRET) return false;
  const m = /^Bearer (.+)$/.exec(authorization ?? "");
  if (!m) return false;
  const a = Buffer.from(m[1]), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
