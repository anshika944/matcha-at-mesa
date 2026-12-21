import { timingSafeEqual } from "node:crypto";

/** Bearer-token check for the scheduled endpoint. Fails closed: no CRON_SECRET configured means nobody is authorised. */
export function cronAuthorised(authorization: string | null | undefined, secret: string | undefined): boolean {
  if (!secret || secret.length < 24) return false;
  const m = /^Bearer (.+)$/.exec(authorization ?? "");
  if (!m) return false;
  const a = Buffer.from(m[1]), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
