/**
 * M8: every automation run leaves one row in automation_logs, written with the service client (the table is service-role write only).
 * Rows hold COUNTS and short enum values only: never digest text, names, tokens or upstream error messages. A failed run stores the
 * error class name, nothing else. Logging can never break a run: if the log row cannot be written the run still happens.
 * Nothing here posts to Slack. buildFailureAlert only builds the text; no sender is wired (see docs/remediation-plan-phase5.md, M8).
 */
import { DIGEST_CHANNEL_ID, APPROVER_SLACK_IDS } from "../slack/constants.ts";

export type RunStatus = "succeeded" | "failed" | "partial";
export type RunOutcome = "new_work" | "duplicate" | "nothing_to_do" | "dry_run" | "failed";

/** Minimal slice of the Supabase client this module uses, so tests can pass the PGlite stand-in. */
export interface LogClient {
  from(table: string): {
    insert(row: Record<string, unknown>): { select(cols: string): { single(): PromiseLike<{ data: { id: string } | null; error: unknown }> } };
    update(row: Record<string, unknown>): { eq(col: string, v: string): PromiseLike<{ error: unknown }> };
  };
}

/** Keeps only finite numbers (one level of nesting is flattened as "a.b"). Strings, arrays and anything else are dropped on purpose. */
export function countsOnly(o: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (v: unknown, prefix: string, depth: number) => {
    if (!v || typeof v !== "object" || Array.isArray(v) || depth > 1) return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9_]{1,40}$/.test(k)) continue;
      if (typeof x === "number" && Number.isFinite(x)) out[prefix + k] = x;
      else walk(x, `${prefix}${k}.`, depth + 1);
    }
  };
  walk(o, "", 0);
  return out;
}

type DigestLine = { ingest: string; drafts?: { created: number; skipped: number }; error?: string };
export type IngestRunReport = { dryRun: boolean; ingest?: unknown; digests: DigestLine[] };

/** Turns a pipeline report into a status, an outcome and counts. Duplicates (nothing new stored) are recorded as their own outcome. */
export function summariseIngest(r: IngestRunReport): { status: RunStatus; outcome: RunOutcome; counts: Record<string, number> } {
  const d = r.digests ?? [];
  const errors = d.filter((x) => x.error).length;
  const dup = d.filter((x) => String(x.ingest).startsWith("duplicate")).length;
  const counts = {
    ...countsOnly(r.ingest),
    digests: d.length, digests_duplicate: dup, digests_errors: errors,
    drafts_created: d.reduce((n, x) => n + (x.drafts?.created ?? 0), 0), drafts_skipped: d.reduce((n, x) => n + (x.drafts?.skipped ?? 0), 0),
  };
  const outcome: RunOutcome = r.dryRun ? "dry_run" : d.length === 0 ? "nothing_to_do" : dup === d.length ? "duplicate" : "new_work";
  return { status: errors > 0 ? "partial" : "succeeded", outcome, counts };
}

export const errorName = (e: unknown): string => {
  const n = e && typeof (e as { name?: unknown }).name === "string" ? (e as { name: string }).name : "Error";
  return /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(n) ? n : "Error";
};

export async function startRun(sb: LogClient, workflow: string, now: () => Date = () => new Date()): Promise<string | null> {
  try {
    const { data, error } = await sb.from("automation_logs").insert({ workflow_type: workflow, status: "running", execution_started_at: now().toISOString() }).select("id").single();
    return error || !data ? null : data.id;
  } catch { return null; }
}

export async function finishRun(sb: LogClient, id: string | null, f: { status: RunStatus; outcome: RunOutcome; counts?: Record<string, number>; errorName?: string }, now: () => Date = () => new Date()): Promise<void> {
  if (!id) return;
  try {
    await sb.from("automation_logs").update({
      status: f.status, execution_completed_at: now().toISOString(), error_message: f.errorName ?? null,
      metadata: { outcome: f.outcome, counts: f.counts ?? {} },
    }).eq("id", id);
  } catch { /* logging must never break the run */ }
}

/** Runs fn between a "running" row and its final status. Rethrows fn's error after recording only its class name. */
export async function recordRun<T>(sb: LogClient | null, workflow: string, fn: () => Promise<T>, summarise: (r: T) => { status: RunStatus; outcome: RunOutcome; counts: Record<string, number> },
  now: () => Date = () => new Date()): Promise<{ result: T; runId: string | null }> {
  const id = sb ? await startRun(sb, workflow, now) : null;
  let result: T;
  try { result = await fn(); }
  catch (e) { if (sb) await finishRun(sb, id, { status: "failed", outcome: "failed", errorName: errorName(e) }, now); throw Object.assign(e instanceof Error ? e : new Error("run failed"), { runId: id }); }
  if (sb) await finishRun(sb, id, summarise(result), now);
  return { result, runId: id };
}

/** Text for a failure alert. Counts and names only. It is addressed to #newsletter-pg and nowhere else; sending is NOT wired. */
export function buildFailureAlert(a: { workflow: string; errorName: string; runId?: string | null; dashboardUrl?: string | null }):
  { channel: string; text: string } {
  const wf = a.workflow.replace(/[^A-Za-z0-9_ -]/g, "").slice(0, 40);
  const lines = [
    `${APPROVER_SLACK_IDS.map((u) => `<@${u}>`).join(" ")} The newsletter automation run "${wf}" failed (${errorName({ name: a.errorName })}).`,
    "No digest or story was approved or published by this run. The run log has the counts; details are in the server logs.",
    ...(a.runId && /^[0-9a-f-]{36}$/i.test(a.runId) ? [`Run: ${a.runId}`] : []),
    ...(a.dashboardUrl && /^https?:\/\//.test(a.dashboardUrl) ? [`Dashboard: ${a.dashboardUrl.replace(/\/+$/, "")}/admin`] : []),
  ];
  return { channel: DIGEST_CHANNEL_ID, text: lines.join("\n") };
}
