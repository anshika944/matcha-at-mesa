/**
 * L3: the one place that holds the Slack ids this project is allowed to know. No imports, so plain node scripts and
 * Next server code can both load it. Every other module imports from here; the SQL constraints repeat the same ids,
 * and constants-drift.test.mjs fails if any copy in code or SQL stops matching.
 */
/** #newsletter-pg: digests are read from here and (once approved) notifications are posted here. The only permitted channel. */
export const DIGEST_CHANNEL_ID = "C0CN3CL9Y1Z";
/** #general_mesa_squad: strictly read-only staff channel. Appears only so code can refuse it by name. */
export const SOURCE_CHANNEL_ID = "C04RK5MMX18";
/** Nidhi J and Anshika Vishwakarma: the only people who may approve or be mentioned. Mirrors the SQL CHECKs. */
export const APPROVER_SLACK_IDS: readonly string[] = ["U0B2DH0MZ2A", "U0C3CJ4NT52"];
