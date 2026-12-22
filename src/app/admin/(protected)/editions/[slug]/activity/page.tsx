import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { requireAdmin } from "@/lib/admin/auth";
import { EditionNav } from "@/components/admin/edition-nav";
import { loadEditionAudit, loadOverview, NEEDS_3E } from "@/lib/workflow/revisions";
import { loadBundle } from "@/lib/workflow/service";

export const dynamic = "force-dynamic";
const LABEL: Record<string, string> = { revision_accepted: "Revision accepted", revision_discarded: "Revision discarded", revision_stale_refused: "Stale proposal refused" };

export default async function ActivityPage({ params }: { params: Promise<{ slug: string }> }) {
  const { sb } = await requireAdmin();
  const { slug } = await params;
  const b = await loadBundle(sb, slug); if (!b) notFound();
  const [audit, overview] = await Promise.all([loadEditionAudit(sb, b.edition.id), loadOverview(sb, b.edition.id, b.stories, b.sections, b.requests)]);
  const names = new Map<string, string>();
  const ids = [...new Set(audit.rows.map((r) => r.admin_id).filter((x): x is string => !!x))];
  if (ids.length) { const { data } = await sb.from("admin_users").select("id,name").in("id", ids); for (const a of (data ?? []) as { id: string; name: string }[]) names.set(a.id, a.name); }
  return (
    <main className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8">
      <EditionNav slug={slug} title={b.edition.title} status={b.edition.status} year={(b.edition as { year?: number }).year ?? 0} active="activity" counts={{ openRequests: overview.openRequests, pendingProposals: overview.pendingProposals }} />
      <h2 className="mt-6 font-display text-2xl text-deep-teal">Admin activity on revisions</h2>
      <p className="mt-1 text-xs text-muted-teal">Append-only. Records who decided what and which fields; never the text itself.</p>
      {!audit.available && <p role="status" className="mt-4 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">{NEEDS_3E}</p>}
      <ul className="mt-4 grid gap-2 text-sm">
        {audit.available && audit.rows.length === 0 && <li className="rounded-2xl border border-dashed border-border-mint p-6 text-center text-muted-teal">No privileged actions yet.</li>}
        {audit.rows.map((r) => (
          <li key={r.id} className="rounded-xl bg-white p-3 ring-1 ring-border-mint">
            <Badge variant={r.action === "revision_accepted" ? "green" : r.action === "revision_stale_refused" ? "tangerine" : "outline"}>{LABEL[r.action] ?? r.action}</Badge>{" "}
            by {r.admin_id ? names.get(r.admin_id) ?? "an admin" : "unknown"} · {new Date(r.created_at).toLocaleString("en-IN")}
            {Array.isArray(r.detail?.fields) && <span className="text-muted-teal"> · fields: {(r.detail.fields as string[]).join(", ")}</span>}
            {typeof r.detail?.revision_no === "number" && <span className="text-muted-teal"> · revision {r.detail.revision_no}</span>}
          </li>
        ))}
      </ul>
    </main>
  );
}
