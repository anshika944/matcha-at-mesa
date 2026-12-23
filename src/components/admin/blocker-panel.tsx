import Link from "next/link";
import type { EditionPanel } from "@/lib/workflow/attestations";

/** "Why can't this edition be approved or published?" Server component, read-only. Lists the databasethe database's own blockers plusapos;s own blockers plus the live counts. */
export function BlockerPanel({ slug, p, heading = "Why this edition cannot be approved or published yet" }: { slug: string; p: EditionPanel; heading?: string }) {
  const { panel } = p;
  const base = `/admin/editions/${slug}`;
  const rows: [string, number, string][] = [
    ["Missing consent or photo clearance", panel.consent.missing, `${base}/consent`],
    ["Revoked attestations", panel.consent.revoked, `${base}/consent`],
    ["Attestations that require review", panel.consent.requiresReview, `${base}/consent`],
    ["Unresolved clarification requests", panel.unresolvedRequests, `${base}/clarifications`],
    ["Notifications with an unknown outcome", panel.ambiguous, `${base}/notifications`],
  ];
  return (
    <section aria-labelledby="blockers-h" data-testid="blocker-panel" className="mt-8 rounded-2xl bg-white p-5 ring-1 ring-border-mint">
      <h2 id="blockers-h" className="font-display text-2xl text-deep-teal">{heading}</h2>
      <dl className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {rows.map(([label, n, href]) => (
          <div key={label} className={`rounded-xl p-3 text-sm ${n > 0 ? "bg-white ring-1 ring-tangerine" : "bg-mint"}`}>
            <dt className="text-xs text-muted-teal">{label}</dt>
            <dd className="mt-1 text-2xl font-semibold text-deep-teal">{n}{n > 0 && <Link href={href} className="ml-2 text-xs font-normal underline underline-offset-2">Open</Link>}</dd>
          </div>
        ))}
      </dl>
      {panel.reasons.length > 0
        ? <ul className="mt-4 list-disc pl-6 text-sm text-deep-teal" aria-label="Reasons">{panel.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
        : <p className="mt-4 text-sm text-deep-teal">Nothing blocks approval or publishing.</p>}
      {!p.dbBlockers && <p className="mt-3 text-xs text-muted-teal">The database blocker check is not available yet (proposed migrations not applied), so only the application&apos;s own checks are shown.</p>}
    </section>
  );
}
