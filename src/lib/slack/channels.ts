/**
 * The channels used until an approver chooses others on the app's Home tab (automation_settings, migration 3l). Collection and the review
 * thread use the chosen ones; the older digest paths below stay locked to these two.
 *  - #newsletter-pg: where digests are read from and where (later, once approved) notifications are posted.
 *  - #general_mesa_squad: the staff channel stories come from. Only createSourceReader (client.ts, read-only) may read it, for
 *    direct collection. Nothing may ever be posted or addressed to it: the asserts below REFUSE it by name.
 */
import { DIGEST_CHANNEL_ID, SOURCE_CHANNEL_ID, APPROVER_SLACK_IDS } from "./constants.ts";
export { DIGEST_CHANNEL_ID, SOURCE_CHANNEL_ID };
/** Stories are read from `sources`; review messages go to `review`, which the database never lets be a source. */
export type Channels = { sources: string[]; review: string };
export const DEFAULT_CHANNELS: Channels = { sources: [SOURCE_CHANNEL_ID], review: DIGEST_CHANNEL_ID };

/** The two people allowed to approve and to be mentioned. Mirrors the database CHECK on slack_outbox. */
export const NOTIFY_MENTION_IDS: readonly string[] = APPROVER_SLACK_IDS;

export function assertNotSourceChannel(channel: string): void {
  if (channel === SOURCE_CHANNEL_ID) throw new Error("Refusing: #general_mesa_squad is strictly read-only and is never addressed by this project.");
}
export function assertDigestChannel(channel: string): void {
  assertNotSourceChannel(channel);
  if (channel !== DIGEST_CHANNEL_ID) throw new Error("Refusing: only #newsletter-pg may be addressed.");
}
