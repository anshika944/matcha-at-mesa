import Link from "next/link";
import { SECTIONS } from "@/lib/newsletter/sections";
import type { Overview } from "@/lib/workflow/revisions";

const card = "rounded-2xl bg-white p-4 ring-1 ring-border-mint";
function Stat({ label, value, href, tone }: { label: string; value: number | string; href?: string; tone?: "warn" }) {
  const inner = (<><p className={`font-display text-3xl ${tone === "warn" && Number(value) > 0 ? "text-tangerine-glow" : "text-deep-teal"}`}>{value}</p><p className="mt-1 text-xs uppercase tracking-wider text-muted-teal">{label}</p></>);
  return href ? <Link href={href} className={`${card} block hover:bg-mint`}>{inner}</Link> : <div className={card}>{inner}</div>;
}

/** Edition overview: counts only, no story text. Server component. */
export function OverviewCards({ o, slug }: { o: Overview; slug: string }) {
  const base = `/admin/editions/${slug}`;
  return (
    <section aria-label="Edition overview" className="mt-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Stories" value={o.total} href={base} />
        <Stat label="Approved" value={o.approved} />
        <Stat label="Rejected" value={o.rejected} />
        <Stat label="Unresolved" value={o.unresolved} tone="warn" />
        <Stat label="Open requests" value={o.openRequests} href={`${base}/clarifications`} tone="warn" />
        <Stat label={o.available ? "Proposals to review" : "Proposals (needs 3e)"} value={o.available ? o.pendingProposals : "–"} href={`${base}/revisions`} tone="warn" />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {/* plain tiles: the section filter chips below already link to each section, and duplicate links made the filter ambiguous */}
        {SECTIONS.map((s) => <div key={s.key} className={card} data-section-count={s.key}><p className="font-display text-2xl text-deep-teal">{o.perSection[s.key] ?? 0}</p><p className="text-xs text-muted-teal">{s.title}</p></div>)}
      </div>
      <p className="mt-3 text-xs text-muted-teal">
        Requests: {Object.entries(o.requests).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(" · ") || "none"} · {o.available ? `${o.responses} clarification answer(s) received` : "clarification answers need the proposed migration 3e"}
      </p>
    </section>
  );
}
