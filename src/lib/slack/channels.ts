/**
 * The only Slack channels this project knows about, in one place.
 *  - #newsletter-pg: where digests are read from and where (later, once approved) notifications are posted.
 *  - #general_mesa_squad: the staff channel stories come from. Only createSourceReader (client.ts, read-only) may read it, for
 *    direct collection. Nothing may ever be posted or addressed to it: the asserts below REFUSE it by name.
 */
export const DIGEST_CHANNEL_ID = "C0CN3CL9Y1Z";
export const SOURCE_CHANNEL_ID = "C04RK5MMX18";

/** The two people allowed to approve and to be mentioned. Mirrors the database CHECK on slack_outbox. */
export const NOTIFY_MENTION_IDS: readonly string[] = ["U0B2DH0MZ2A", "U0C3CJ4NT52"];

export function assertNotSourceChannel(channel: string): void {
  if (channel === SOURCE_CHANNEL_ID) throw new Error("Refusing: #general_mesa_squad is strictly read-only and is never addressed by this project.");
}
export function assertDigestChannel(channel: string): void {
  assertNotSourceChannel(channel);
  if (channel !== DIGEST_CHANNEL_ID) throw new Error("Refusing: only #newsletter-pg may be addressed.");
}
