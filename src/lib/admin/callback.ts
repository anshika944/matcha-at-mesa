/**
 * L7: the emailed link must not spend its one-time token when it is merely opened. Mail scanners and link previewers fetch URLs with GET,
 * and would burn the token before the person clicks. So GET only shows a confirmation page, and the token is exchanged by a POST from
 * that page. Pure helpers, no imports, unit tested.
 */
import { isLinkType } from "./password-policy.ts";

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export type LinkParams = { tokenHash?: string; type?: string; code?: string };
const TOKEN = /^[A-Za-z0-9._~-]{8,512}$/;

/** A link we can offer a confirmation button for: a well-formed token_hash with an allowed type, or a well-formed code. */
export function usableLink(p: LinkParams): boolean {
  if (p.tokenHash && isLinkType(p.type) && TOKEN.test(p.tokenHash)) return true;
  return Boolean(p.code && TOKEN.test(p.code));
}

export function confirmPageHtml(p: LinkParams): string {
  const field = (n: string, v?: string) => (v ? `<input type="hidden" name="${n}" value="${escapeHtml(v)}">` : "");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>Confirm sign-in link</title>` +
    `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:15vh auto;padding:0 1rem;color:#1f2a24}` +
    `button{font:inherit;padding:.7rem 1.2rem;border:0;border-radius:.5rem;background:#3d5a45;color:#fff;cursor:pointer}</style></head><body>` +
    `<main><h1 style="font-size:1.3rem">Continue to the Mesa Brief admin</h1>` +
    `<p>Press the button to confirm this link and set your password. The link can be used once.</p>` +
    `<form method="post" action="/admin/auth/callback" data-testid="confirm-link">${field("token_hash", p.tokenHash)}${field("type", p.type)}${field("code", p.code)}` +
    `<button type="submit" data-testid="confirm-link-button">Continue</button></form></main></body></html>`;
}

/**
 * CSRF guard for the POST: the Origin (or, failing that, Referer) must be on the host this request was sent to. The host is taken from the
 * request headers (x-forwarded-host first, as set by the hosting proxy), not from a configured URL, so it also works behind a proxy.
 * A request with neither Origin nor Referer is refused.
 */
export function sameOrigin(headers: { get(n: string): string | null }, expectedHost?: string | null): boolean {
  const host = (expectedHost ?? headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
  if (!host) return false;
  const from = headers.get("origin") ?? headers.get("referer");
  if (!from) return false;
  try { return new URL(from).host.toLowerCase() === host; } catch { return false; }
}
