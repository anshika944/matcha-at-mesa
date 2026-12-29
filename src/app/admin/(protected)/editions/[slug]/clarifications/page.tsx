import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { requireAdmin } from "@/lib/admin/auth";
import { EditionNav } from "@/components/admin/edition-nav";
import { FIELD_NAME, isDashboardOnly, loadClarifications, loadOverview, NEEDS_3E } from "@/lib/workflow/revisions";
import { loadBundle } from "@/lib/workflow/service";
import { loadEditionPanel } from "@/lib/workflow/attestations";
import { BlockerPanel } from "@/components/admin/blocker-panel";

export const dynamic = "force-dynamic";
const FILTERS = [["all", "All"], ["open", "Open"], ["answered", "Answered"], ["expired", "Expired"], ["resolved", "Resolved"]] as const;
const inFilter = (status: string, f: string) => f === "all" || (f === "open" && ["pending", "sent"].includes(status)) || (f === "answered" && status === "responded") || (f === "expired" && status === "expired") || (f === "resolved" && ["resolved", "confirmed_no_updates", "cancelled"].includes(status));
const REASON: Record<string, string> = {
  ok: "recorded", unauthorised_user: "not an approver", unknown_request: "no such request", field_not_requested: "field was not asked for", dashboard_only_field: "dashboard-only field", private_data: "contained private data",
  suspicious_text: "looked like an instruction", markup_or_control_characters: "contained markup", already_recorded: "already recorded", field_already_answered: "field already answered", request_expired: "request expired",
  predates_request: "written before the request",
};

export default async function ClarificationsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ f?: string; q?: string }> }) {
  const { sb } = await requireAdmin();
  const { slug } = await params; const q = await searchParams;
  const b = await loadBundle(sb, slug); if (!b) notFound();
  const [view, overview] = await Promise.all([loadClarifications(sb, b.edition.id), loadOverview(sb, b.edition.id, b.stories, b.sections, b.requests)]);
  const panel = await loadEditionPanel(sb, { editionId: b.edition.id, status: b.edition.status, year: (b.edition as { year?: number }).year ?? 0, fallbackBlockers: b.blockers, requests: b.requests });
  const f = FILTERS.some(([k]) => k === q.f) ? (q.f as string) : "all";
  const needle = (q.q ?? "").trim().toLowerCase().slice(0, 80);
  const rows = view.requests.filter((r) => inFilter(r.request_status, f) && (!needle || (r.headline ?? "").toLowerCase().includes(needle) || (r.digest_item_ref ?? "").includes(needle)));
  return (
    <main className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8">
      <EditionNav slug={slug} title={b.edition.title} status={b.edition.status} year={(b.edition as { year?: number }).year ?? 0} active="clarifications" counts={{ openRequests: overview.openRequests, pendingProposals: overview.pendingProposals, ...panel.counts }} />
      <p className="mt-4 max-w-3xl text-sm text-muted-teal">Requests for missing information and the answers approvers gave in the #newsletter-pg thread. <strong>Consent and photo clearance are recorded by a full admin on the <Link href={`/admin/editions/${slug}/consent`} className="underline underline-offset-2">Consent tab</Link> only</strong>: a Slack reply never counts as consent or clearance. Nothing on this page sends anything to Slack.</p>
      <BlockerPanel slug={slug} p={panel} />
      {!view.available && <p role="status" className="mt-4 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">{NEEDS_3E} Requests are shown; received answers and the reply audit are not.</p>}
      <div className="mt-5 flex flex-wrap items-center gap-2" aria-label="Request filter">
        {FILTERS.map(([k, label]) => <Link key={k} href={`?f=${k}${needle ? `&q=${encodeURIComponent(needle)}` : ""}`} aria-current={f === k ? "true" : undefined} className={`rounded-full px-3 py-1.5 text-sm ${f === k ? "bg-deep-teal text-white" : "bg-white ring-1 ring-border-mint"}`}>{label}</Link>)}
        <form method="get" className="ml-auto flex gap-2" role="search"><input type="hidden" name="f" value={f} /><input name="q" defaultValue={needle} placeholder="Search story or item" aria-label="Search requests" className="rounded-xl border border-border-mint bg-white px-3 py-1.5 text-sm" /></form>
      </div>
      <h2 className="mt-6 font-display text-2xl text-deep-teal">Requests ({rows.length})</h2>
      <ul className="mt-3 grid gap-3">
        {rows.length === 0 && <li className="rounded-2xl border border-dashed border-border-mint p-6 text-center text-sm text-muted-teal">No requests in this view.</li>}
        {rows.map((r) => (
          <li key={r.id} className="rounded-2xl bg-white p-4 ring-1 ring-border-mint" data-request-status={r.request_status}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-deep-teal">{r.digest_item_ref ? `${r.digest_item_ref} · ` : ""}{r.headline ?? "Untitled story"}</p>
              <Badge variant={["resolved", "responded"].includes(r.request_status) ? "green" : r.request_status === "expired" ? "tangerine" : "outline"}>{r.request_status.replace(/_/g, " ")}</Badge>
            </div>
            <p className="mt-1 text-xs text-muted-teal">Opened {new Date(r.created_at).toLocaleDateString("en-IN")}{r.resolved_at ? ` · resolved ${new Date(r.resolved_at).toLocaleDateString("en-IN")}` : ""}</p>
            <ul className="mt-3 grid gap-1 text-sm">
              {(r.fields_needed ?? []).map((fld) => {
                const a = r.answered[fld.field];
                return (
                  <li key={fld.field} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-[11rem] text-deep-teal">{FIELD_NAME[fld.field] ?? fld.field}</span>
                    {isDashboardOnly(fld.field) ? <Badge variant="outline">dashboard attestation only</Badge>
                      : a ? <><Badge variant="green">answered</Badge><span className="rounded-lg bg-mint px-2 py-0.5">{a.value}</span><span className="text-xs text-muted-teal">by {a.slack_user_id} · {new Date(a.created_at).toLocaleString("en-IN")}</span></>
                      : r.request_status === "expired" ? <Badge variant="tangerine">expired, no answer</Badge> : <Badge variant="tangerine">awaiting answer</Badge>}
                  </li>
                );
              })}
            </ul>
            {r.dashboardOnly.length > 0 && <p className="mt-2 text-xs text-muted-teal">{r.dashboardOnly.map((x) => FIELD_NAME[x]).join(" and ")}: a full admin records this on the <Link href={`/admin/editions/${slug}/consent`} className="underline underline-offset-2">Consent tab</Link>. A Slack reply is never accepted for it.</p>}
            {r.resolution_note && <p className="mt-2 text-xs text-muted-teal">Resolution note: {r.resolution_note}</p>}
          </li>
        ))}
      </ul>
      <h2 className="mt-10 font-display text-2xl text-deep-teal">Reply audit</h2>
      <p className="mt-1 text-xs text-muted-teal">Every reply that looked like an answer, with the outcome. Reply text is never stored.</p>
      <div className="mt-3 overflow-x-auto rounded-2xl bg-white ring-1 ring-border-mint">
        <table className="w-full min-w-[34rem] text-left text-sm">
          <thead className="text-xs uppercase tracking-wider text-muted-teal"><tr><th className="p-3">When</th><th className="p-3">From</th><th className="p-3">Item · field</th><th className="p-3">Outcome</th></tr></thead>
          <tbody>
            {view.audit.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-muted-teal">No replies recorded.</td></tr>}
            {view.audit.map((a) => <tr key={a.id} className="border-t border-border-mint"><td className="p-3">{new Date(a.created_at).toLocaleString("en-IN")}</td><td className="p-3">{a.slack_user_id}</td><td className="p-3">{a.item_ref ?? "–"} · {a.field ?? "–"}</td>
              <td className="p-3"><Badge variant={a.outcome === "accepted" ? "green" : "outline"}>{a.outcome}</Badge> {REASON[a.reason] ?? a.reason.replace(/_/g, " ")}</td></tr>)}
          </tbody>
        </table>
      </div>
    </main>
  );
}
