import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { requireAdmin } from "@/lib/admin/auth";
import { EditionNav } from "@/components/admin/edition-nav";
import { SECTIONS } from "@/lib/newsletter/sections";
import { REVISION_STATUS_LABEL } from "@/lib/workflow/revision-diff";
import { loadOverview, loadRevisionList, NEEDS_3E } from "@/lib/workflow/revisions";
import { loadBundle } from "@/lib/workflow/service";

export const dynamic = "force-dynamic";
const STATUSES = ["all", "proposed", "accepted", "discarded", "superseded", "failed"] as const;

export default async function RevisionsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ s?: string; section?: string; q?: string }> }) {
  const { sb } = await requireAdmin();
  const { slug } = await params; const q = await searchParams;
  const b = await loadBundle(sb, slug); if (!b) notFound();
  const [list, overview] = await Promise.all([loadRevisionList(sb, b.edition.id), loadOverview(sb, b.edition.id, b.stories, b.sections, b.requests)]);
  const s = (STATUSES as readonly string[]).includes(q.s ?? "") ? (q.s as string) : "proposed";
  const section = SECTIONS.some((x) => x.key === q.section) ? q.section : undefined;
  const needle = (q.q ?? "").trim().toLowerCase().slice(0, 80);
  const items = list.items.filter((r) => (s === "all" || r.status === s) && (!section || r.sectionKey === section) && (!needle || r.headline.toLowerCase().includes(needle)));
  const href = (over: Record<string, string | undefined>) => { const p = new URLSearchParams(); const m = { s, section, q: needle || undefined, ...over }; for (const [k, v] of Object.entries(m)) if (v) p.set(k, v); return `?${p}`; };
  return (
    <main className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8">
      <EditionNav slug={slug} title={b.edition.title} status={b.edition.status} year={(b.edition as { year?: number }).year ?? 0} active="revisions" counts={{ openRequests: overview.openRequests, pendingProposals: overview.pendingProposals }} />
      <p className="mt-4 max-w-3xl text-sm text-muted-teal">Revised drafts proposed after clarification answers arrived. A proposal never changes a story until a full admin accepts chosen fields. Accepting content that differs withdraws any approval; nothing here publishes.</p>
      {!list.available && <p role="status" className="mt-4 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">{NEEDS_3E}</p>}
      <div className="mt-5 flex flex-wrap items-center gap-2" aria-label="Status filter">
        {STATUSES.map((k) => <Link key={k} href={href({ s: k })} aria-current={s === k ? "true" : undefined} className={`rounded-full px-3 py-1.5 text-sm ${s === k ? "bg-deep-teal text-white" : "bg-white ring-1 ring-border-mint"}`}>{k === "all" ? "All" : REVISION_STATUS_LABEL[k]}</Link>)}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Section filter">
        <Link href={href({ section: undefined })} className={`rounded-full px-3 py-1 text-xs ${!section ? "bg-deep-teal text-white" : "bg-white ring-1 ring-border-mint"}`}>All sections</Link>
        {SECTIONS.map((x) => <Link key={x.key} href={href({ section: x.key })} className={`rounded-full px-3 py-1 text-xs ${section === x.key ? "bg-deep-teal text-white" : "bg-white ring-1 ring-border-mint"}`}>{x.title}</Link>)}
        <form method="get" className="ml-auto flex gap-2" role="search"><input type="hidden" name="s" value={s} />{section && <input type="hidden" name="section" value={section} />}<input name="q" defaultValue={needle} placeholder="Search headlines" aria-label="Search revisions" className="rounded-xl border border-border-mint bg-white px-3 py-1.5 text-sm" /></form>
      </div>
      <h2 className="mt-6 font-display text-2xl text-deep-teal">Proposals ({items.length})</h2>
      <ul className="mt-3 grid gap-3">
        {list.available && items.length === 0 && <li className="rounded-2xl border border-dashed border-border-mint p-8 text-center text-sm text-muted-teal">{s === "proposed" ? "Nothing is waiting for review." : "No proposals in this view."}</li>}
        {items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4 ring-1 ring-border-mint">
            <div className="min-w-0"><p className="truncate font-medium text-deep-teal">{r.headline}</p>
              <p className="text-xs text-muted-teal">{SECTIONS.find((x) => x.key === r.sectionKey)?.title ?? "—"} · {r.revision_no ? `revision ${r.revision_no}` : "failed attempt"} · created {new Date(r.created_at).toLocaleString("en-IN")}{r.failure_code ? ` · ${r.failure_code}` : ""}</p></div>
            <div className="flex items-center gap-2">
              {r.storyEditedSince && <Badge variant="tangerine">story edited since</Badge>}
              <Badge variant={r.status === "accepted" ? "green" : r.status === "proposed" ? "tangerine" : "outline"}>{REVISION_STATUS_LABEL[r.status] ?? r.status}</Badge>
              {r.status !== "failed" && <Link href={`/admin/editions/${slug}/revisions/${r.id}`} className="rounded-full bg-deep-teal px-4 py-2 text-sm font-semibold text-white">{r.status === "proposed" ? "Review" : "View"}</Link>}
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
}
