import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { isSampleYear } from "@/lib/workflow/revision-diff";

export type NavCounts = { openRequests?: number; pendingProposals?: number; consentIssues?: number; ambiguous?: number };
const TABS = [
  { key: "stories", label: "Stories", href: (s: string) => `/admin/editions/${s}` },
  { key: "clarifications", label: "Clarifications", href: (s: string) => `/admin/editions/${s}/clarifications` },
  { key: "revisions", label: "Revisions", href: (s: string) => `/admin/editions/${s}/revisions` },
  { key: "consent", label: "Consent", href: (s: string) => `/admin/editions/${s}/consent` },
  { key: "notifications", label: "Notifications", href: (s: string) => `/admin/editions/${s}/notifications` },
  { key: "activity", label: "Activity", href: (s: string) => `/admin/editions/${s}/activity` },
] as const;

/** Sub-navigation shared by every edition screen, plus the sample-data banner. Server component: no client code. */
export function EditionNav({ slug, title, status, year, active, counts }: { slug: string; title: string; status: string; year: number; active: (typeof TABS)[number]["key"]; counts?: NavCounts }) {
  return (
    <div>
      <Link href="/admin" className="text-sm text-muted-teal underline underline-offset-2">← All editions</Link>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl text-deep-teal sm:text-4xl">{title}</h1>
          <p className="mt-1 text-sm text-muted-teal">Status: <strong>{status.replace(/_/g, " ")}</strong></p>
        </div>
        <Link href={`/admin/preview/${slug}`} className="text-sm text-deep-teal underline underline-offset-2">Draft preview</Link>
      </div>
      {isSampleYear(year) && <p role="note" className="mt-4 rounded-2xl border border-tangerine bg-white p-3 text-sm text-deep-teal"><strong>SAMPLE EDITION</strong> — fake test data for a staging or local database. It can never be published and never mixes with a real edition.</p>}
      <nav aria-label="Edition sections" className="mt-5 flex flex-wrap gap-2 border-b border-border-mint pb-3">
        {TABS.map((t) => {
          const n = t.key === "clarifications" ? counts?.openRequests : t.key === "revisions" ? counts?.pendingProposals : t.key === "consent" ? counts?.consentIssues : t.key === "notifications" ? counts?.ambiguous : undefined;
          return (
            <Link key={t.key} href={t.href(slug)} aria-current={active === t.key ? "page" : undefined}
              className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold ${active === t.key ? "bg-deep-teal text-white" : "bg-white text-deep-teal ring-1 ring-border-mint hover:bg-mint"}`}>
              {t.label}{n ? <Badge variant={active === t.key ? "outlineDark" : "tangerine"}>{n}</Badge> : null}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
