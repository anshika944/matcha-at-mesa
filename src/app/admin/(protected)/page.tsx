import Link from "next/link";
import { ArrowUpRight, Eye } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin/auth";
import { isSampleYear } from "@/lib/workflow/revision-diff";

export const dynamic = "force-dynamic";

const LABEL: Record<string, string> = {
  draft: "Draft", collecting: "Collecting", awaiting_admin_input: "Awaiting admin input", content_ready: "Content ready",
  draft_generated: "Draft generated", awaiting_admin_approval: "Awaiting admin approval", changes_requested: "Changes requested",
  approved: "Approved", published: "Published", archived: "Archived",
};

export default async function AdminHome() {
  const { sb, admin } = await requireAdmin();
  const { data: editions, error } = await sb
    .from("newsletter_editions")
    .select("id,title,slug,month,year,status,updated_at,published_at")
    .order("year", { ascending: false })
    .order("month", { ascending: false });

  const ids = (editions ?? []).map((e) => e.id);
  // Pending proposals / open requests per edition. Tolerant: if migration 3e is not applied the counts are simply absent.
  const proposals = new Map<string, number>(), open = new Map<string, number>();
  if (ids.length) {
    const [pr, rq] = await Promise.all([
      sb.from("story_revisions").select("edition_id").eq("status", "proposed").in("edition_id", ids),
      sb.from("missing_content_requests").select("edition_id").in("request_status", ["pending", "sent"]).in("edition_id", ids),
    ]);
    for (const r of (pr.data ?? []) as { edition_id: string }[]) proposals.set(r.edition_id, (proposals.get(r.edition_id) ?? 0) + 1);
    for (const r of (rq.data ?? []) as { edition_id: string }[]) open.set(r.edition_id, (open.get(r.edition_id) ?? 0) + 1);
  }
  // Read-only view of protected settings. Whitelisted keys only: IDs are never rendered, and there is no form that writes this table.
  const { data: st } = await sb.from("automation_settings").select("*").eq("id", 1).maybeSingle();
  const flag = (v: unknown) => (v === true ? "on" : v === false ? "off" : "n/a");
  const settings = st as Record<string, unknown> | null;

  return (
    <main className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8">
      <h1 className="font-display text-4xl text-deep-teal">Editions</h1>
      <p className="mt-2 text-sm text-muted-teal">Signed in as {admin.email}. Drafts are visible only here, never on the public site.</p>

      {error && <p role="alert" className="mt-6 rounded-2xl border border-tangerine bg-white p-5 text-sm text-deep-teal">Couldn&apos;t load editions: {error.message}</p>}
      {!error && editions?.length === 0 && <p className="mt-6 rounded-3xl border border-dashed border-border-mint p-10 text-center text-sm text-muted-teal">No editions yet.</p>}

      <ul className="mt-8 grid gap-4">
        {editions?.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center justify-between gap-4 rounded-3xl bg-white p-5 ring-1 ring-border-mint sm:p-6">
            <div>
              <p className="font-display text-2xl text-deep-teal">{e.title}</p>
              <p className="mt-1 text-xs text-muted-teal">/newsletter/{e.slug} · updated {new Date(e.updated_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</p>
            </div>
            <div className="flex items-center gap-3">
              {isSampleYear(e.year) && <Badge variant="tangerine">SAMPLE</Badge>}
              {(proposals.get(e.id) ?? 0) > 0 && <Badge variant="tangerine">{proposals.get(e.id)} proposal{proposals.get(e.id) === 1 ? "" : "s"} to review</Badge>}
              {(open.get(e.id) ?? 0) > 0 && <Badge variant="outline">{open.get(e.id)} open request{open.get(e.id) === 1 ? "" : "s"}</Badge>}
              <Badge variant={e.status === "published" ? "mint" : "outline"}>{LABEL[e.status] ?? e.status}</Badge>
              <Button asChild size="sm" variant="outlineLight"><Link href={`/admin/preview/${e.slug}`}><Eye /> Preview</Link></Button>
              <Button asChild size="sm"><Link href={`/admin/editions/${e.slug}`}>Manage</Link></Button>
              {e.status === "published" && <Button asChild size="sm"><Link href={`/newsletter/${e.slug}`}>Public page <ArrowUpRight /></Link></Button>}
            </div>
          </li>
        ))}
      </ul>
      <section aria-label="Protected settings" data-testid="protected-settings" className="mt-10 rounded-3xl bg-white p-5 ring-1 ring-border-mint">
        <h2 className="font-display text-xl text-deep-teal">Protected settings (read only)</h2>
        <p className="mt-1 text-xs text-muted-teal">Channels are chosen in Slack, on the Home tab of the Matcha at Mesa app. Approver accounts and the environment are changed only by the project owner in the database.</p>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-4">
          <div><dt className="text-muted-teal">Environment</dt><dd>{typeof settings?.environment === "string" ? settings.environment : "n/a"}</dd></div>
          <div><dt className="text-muted-teal">Automation</dt><dd>{flag(settings?.enabled)}</dd></div>
          <div><dt className="text-muted-teal">Dry run</dt><dd>{flag(settings?.dry_run)}</dd></div>
          <div><dt className="text-muted-teal">Slack notifications</dt><dd>{flag(settings?.notifications_enabled)}</dd></div>
        </dl>
      </section>
      <p className="mt-6 text-sm text-muted-teal">Open an edition with Manage to edit stories, track missing content and review approvals. Approval and publishing controls stay switched off until enabled by feature flag.</p>
    </main>
  );
}
