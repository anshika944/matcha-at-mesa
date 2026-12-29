/**
 * L3: the one place that holds the Slack ids this project is allowed to know. No imports, so plain node scripts and
 * Next server code can both load it. Every other module imports from here; the SQL constraints repeat the same ids,
 * and constants-drift.test.mjs fails if any copy in code or SQL stops matching.
 */
/** #newsletter-pg: the newsletter communication channel. The notifier posts here (drafts, questions, approval requests, confirmations) and replies are read here. The ONLY channel that may be written to. */
export const NEWSLETTER_CHANNEL_ID = "C0CN3CL9Y1Z";
/** Older name for the same channel, kept so existing imports keep working. */
export const DIGEST_CHANNEL_ID = NEWSLETTER_CHANNEL_ID;
/** #general_mesa_squad: the SOURCE channel. Newsletter content is read from here (read-only, by the reader credential). Never written to. Policy changed by the owner on 2026-12-24; earlier versions refused it. */
export const SOURCE_CHANNEL_ID = "C04RK5MMX18";
/** Channels the reader credential may read: the source channel, and the newsletter channel (for replies to our own messages). Nothing else. */
export const READ_CHANNEL_IDS: readonly string[] = [SOURCE_CHANNEL_ID, NEWSLETTER_CHANNEL_ID];
/** Channels the notifier credential may write to. The source channel is never in this list. */
export const WRITE_CHANNEL_IDS: readonly string[] = [NEWSLETTER_CHANNEL_ID];
/** Nidhi J and Anshika Vishwakarma: the only people who may approve or be mentioned. Mirrors the SQL CHECKs. */
export const APPROVER_SLACK_IDS: readonly string[] = ["U0B2DH0MZ2A", "U0C3CJ4NT52"];
