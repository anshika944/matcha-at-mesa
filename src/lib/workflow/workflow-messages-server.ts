import "server-only";
import { flags } from "../flags.ts";
import { createSupabaseServiceClient } from "../supabase/admin.ts";
import { createSupabaseStore } from "../pipeline/supabase-store.ts";
import { queueWorkflowMessage, type QueueResult, type WorkflowKind } from "./workflow-messages.ts";

/** Best effort and silent: a failure here never changes the result of the admin action that triggered it. Queues only; nothing is posted. */
export async function queueAfter(kind: WorkflowKind, slug: string): Promise<QueueResult> {
  if (!flags.dbIngest() || !flags.notifyQueue()) return { queued: false, reason: "not_ready" };
  try {
    const sb = createSupabaseServiceClient();
    const store = { ...createSupabaseStore(sb), async digestIdForEdition(s: string) {
      const r = await sb.from("slack_digests").select("digest_id, newsletter_editions!inner(slug)").eq("newsletter_editions.slug", s).order("ingested_at", { ascending: false }).limit(1);
      return (r.data?.[0] as { digest_id?: string } | undefined)?.digest_id ?? null;
    } };
    return await queueWorkflowMessage({ store, kind, slug, dashboardBase: process.env.NEXT_PUBLIC_SITE_URL ?? null, siteBase: process.env.NEXT_PUBLIC_SITE_URL ?? null });
  } catch { return { queued: false, reason: "refused" }; }
}
