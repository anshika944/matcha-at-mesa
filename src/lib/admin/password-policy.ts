/** Password rules for the admin set-password page. Pure so it can be unit tested. */
export function checkNewPassword(password: unknown, confirm: unknown): string | null {
  if (typeof password !== "string" || typeof confirm !== "string") return "Enter a password.";
  if (password.length < 12) return "Use at least 12 characters.";
  if (password.length > 128) return "Use at most 128 characters.";
  if (password !== confirm) return "The two passwords do not match.";
  if (/^(.)\1+$/.test(password)) return "Choose a less repetitive password.";
  return null;
}

/** Only these link types may reach the callback; anything else is rejected. */
export const ALLOWED_LINK_TYPES = ["recovery", "invite"] as const;
export type LinkType = (typeof ALLOWED_LINK_TYPES)[number];
export const isLinkType = (v: unknown): v is LinkType => (ALLOWED_LINK_TYPES as readonly unknown[]).includes(v);
