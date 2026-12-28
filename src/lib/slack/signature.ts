import { createHmac, timingSafeEqual } from "node:crypto";

/** Slack request signing (v0): HMAC-SHA256 over `v0:<timestamp>:<raw body>`; requests older than five minutes are refused. */
export function verifySlackSignature(a: { secret: string | undefined; timestamp: string | null; signature: string | null; rawBody: string; now?: number }): boolean {
  if (!a.secret || !a.signature || !a.timestamp || !/^\d{1,12}$/.test(a.timestamp)) return false;
  if (Math.abs((a.now ?? Date.now()) / 1000 - Number(a.timestamp)) > 300) return false;
  const expected = Buffer.from(`v0=${createHmac("sha256", a.secret).update(`v0:${a.timestamp}:${a.rawBody}`).digest("hex")}`);
  const given = Buffer.from(a.signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
