/**
 * Two Slack credentials, never shared:
 *   SLACK_READER_TOKEN   : read scopes only. Used by the reader (source channel, and replies in the newsletter channel).
 *   SLACK_NOTIFIER_TOKEN : chat:write only. Used by the notifier (newsletter channel only).
 * Errors name the variable, never the value.
 */
type Env = Record<string, string | undefined>;

export function readerToken(env: Env = process.env): string {
  if (env.SLACK_BOT_TOKEN && !env.SLACK_READER_TOKEN) throw new Error("SLACK_BOT_TOKEN was renamed: set SLACK_READER_TOKEN (read scopes) and SLACK_NOTIFIER_TOKEN (chat:write) as two separate credentials.");
  const t = env.SLACK_READER_TOKEN;
  if (!t) throw new Error("SLACK_READER_TOKEN is not set.");
  return t;
}
export function notifierToken(env: Env = process.env): string {
  const t = env.SLACK_NOTIFIER_TOKEN;
  if (!t) throw new Error("SLACK_NOTIFIER_TOKEN is not set.");
  return t;
}
/** The reader and the notifier must never use the same credential. */
export function assertSeparateCredentials(env: Env = process.env): void {
  if (env.SLACK_READER_TOKEN && env.SLACK_NOTIFIER_TOKEN && env.SLACK_READER_TOKEN === env.SLACK_NOTIFIER_TOKEN) {
    throw new Error("SLACK_READER_TOKEN and SLACK_NOTIFIER_TOKEN must be two different credentials.");
  }
  if (env.SLACK_BOT_TOKEN && (env.SLACK_BOT_TOKEN === env.SLACK_READER_TOKEN || env.SLACK_BOT_TOKEN === env.SLACK_NOTIFIER_TOKEN)) {
    throw new Error("SLACK_BOT_TOKEN is retired and must not duplicate either new credential.");
  }
}
