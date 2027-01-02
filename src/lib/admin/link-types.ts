/** Only Supabase's sign-in link may reach the callback; anything else (recovery, invite, signup, email change) is rejected. */
export const ALLOWED_LINK_TYPES = ["email", "magiclink"] as const;
export type LinkType = (typeof ALLOWED_LINK_TYPES)[number];
export const isLinkType = (v: unknown): v is LinkType => (ALLOWED_LINK_TYPES as readonly unknown[]).includes(v);
