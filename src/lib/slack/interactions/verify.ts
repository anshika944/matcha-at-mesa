import { createHmac, timingSafeEqual } from "node:crypto";

/** Slack signs every interactive request: v0=HMAC_SHA256(signing secret, "v0:" + timestamp + ":" + raw body). Replays older than 5 minutes are refused. */
export const MAX_SKEW_SECONDS = 300;
export type SignatureCheck = { ok: true } | { ok: false; code: "not_configured" | "missing_headers" | "bad_timestamp" | "stale_timestamp" | "bad_signature" };

export function verifySlackSignature(o: { signingSecret: string | undefined; timestamp: string | null | undefined; signature: string | null | undefined; rawBody: string; nowSeconds?: number }): SignatureCheck {
  if (!o.signingSecret || o.signingSecret.length < 16) return { ok: false, code: "not_configured" };
  if (!o.timestamp || !o.signature) return { ok: false, code: "missing_headers" };
  if (!/^\d{10}$/.test(o.timestamp)) return { ok: false, code: "bad_timestamp" };
  const now = o.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(o.timestamp)) > MAX_SKEW_SECONDS) return { ok: false, code: "stale_timestamp" };
  const expected = "v0=" + createHmac("sha256", o.signingSecret).update(`v0:${o.timestamp}:${o.rawBody}`).digest("hex");
  const a = Buffer.from(o.signature), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b) ? { ok: true } : { ok: false, code: "bad_signature" };
}
