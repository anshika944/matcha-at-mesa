import Link from "next/link";
import { ArrowUpRight, Eye } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin/auth";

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
              <Badge variant={e.status === "published" ? "mint" : "outline"}>{LABEL[e.status] ?? e.status}</Badge>
              <Button asChild size="sm" variant="outlineLight"><Link href={`/admin/preview/${e.slug}`}><Eye /> Preview</Link></Button>
              <Button asChild size="sm"><Link href={`/admin/editions/${e.slug}`}>Manage</Link></Button>
              {e.status === "published" && <Button asChild size="sm"><Link href={`/newsletter/${e.slug}`}>Public page <ArrowUpRight /></Link></Button>}
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-10 text-sm text-muted-teal">Open an edition with Manage to edit stories, track missing content and review approvals. Approval and publishing controls stay switched off until enabled by feature flag.</p>
    </main>
  );
}
