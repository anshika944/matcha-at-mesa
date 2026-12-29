/**
 * The only Slack channels this project knows about, in one place.
 *  - #general_mesa_squad (source): READ ONLY. Newsletter content is collected from here. Never written to.
 *  - #newsletter-pg (newsletter): the notifier writes here, and replies to our messages are read here.
 * Any other channel is refused for both reading and writing.
 */
import { DIGEST_CHANNEL_ID, NEWSLETTER_CHANNEL_ID, SOURCE_CHANNEL_ID, READ_CHANNEL_IDS, WRITE_CHANNEL_IDS, APPROVER_SLACK_IDS } from "./constants.ts";
export { DIGEST_CHANNEL_ID, NEWSLETTER_CHANNEL_ID, SOURCE_CHANNEL_ID };

/** The two people allowed to approve and to be mentioned. Mirrors the database CHECK on slack_outbox. */
export const NOTIFY_MENTION_IDS: readonly string[] = APPROVER_SLACK_IDS;

export function assertNotSourceChannel(channel: string): void {
  if (channel === SOURCE_CHANNEL_ID) throw new Error("Refusing: #general_mesa_squad is the read-only source channel and is never written to.");
}
/** Reading: the source channel or the newsletter channel, nothing else. */
export function assertReadChannel(channel: string): void {
  if (!READ_CHANNEL_IDS.includes(channel)) throw new Error("Refusing: this channel is not on the read allow-list.");
}
/** Writing: #newsletter-pg only. */
export function assertWriteChannel(channel: string): void {
  assertNotSourceChannel(channel);
  if (!WRITE_CHANNEL_IDS.includes(channel)) throw new Error("Refusing: only #newsletter-pg may be written to.");
}
/** Kept for existing callers: the newsletter channel only (used for replies and posting). */
export function assertDigestChannel(channel: string): void {
  assertWriteChannel(channel);
}
