import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin/auth";
import { SECTIONS } from "@/lib/newsletter/sections";
import { flags } from "@/lib/flags";
import { approvalState, canApprove, PROTECTED_EDITION_SLUGS } from "@/lib/workflow/editorial";
import { loadBundle, loadSourceChanges, toActor } from "@/lib/workflow/service";
import { EditionNav } from "@/components/admin/edition-nav";
import { OverviewCards } from "@/components/admin/overview-cards";
import { loadOverview } from "@/lib/workflow/revisions";
import { loadEditionPanel } from "@/lib/workflow/attestations";
import { BlockerPanel } from "@/components/admin/blocker-panel";
import { createStoryAction, syncFromSlackAction, editionDecisionAction, publishAction, rollbackAction, updateRequestAction, acknowledgeSourceChangeAction, requestApprovalAction } from "@/app/admin/editions/actions";

export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = { draft: "Draft", awaiting_review: "Awaiting review", changes_requested: "Changes requested", approved: "Approved", rejected: "Rejected", published: "Published" };
const ORIGIN: Record<string, string> = { ai_generated: "original AI draft", admin_edited: "edited by an admin", admin_created: "written by an admin", imported: "imported" };
function sourceLabel(srcs: Record<string, unknown>[] | undefined, type: string | null) {
  const n = srcs?.length ?? 0; const first = srcs?.[0]?.source_platform as string | undefined;
  return n ? `${n} ${first ?? "source"}${n > 1 ? " sources" : " source"}${srcs!.some((x) => x.verified_at) ? " (verified)" : " (unverified)"}` : type ?? "none recorded";
}
const field = "w-full rounded-xl border border-border-mint bg-white px-3 py-2 text-sm text-deep-teal";

export default async function EditionAdminPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ section?: string; q?: string; status?: string; msg?: string; error?: string }> }) {
  const { sb, admin } = await requireAdmin();
  const { slug } = await params;
  const q = await searchParams;
  const b = await loadBundle(sb, slug);
  if (!b) notFound();

  const protectedEdition = PROTECTED_EDITION_SLUGS.includes(b.edition.slug);
  const secKey = (id: string) => b.sections.find((s) => s.id === id)?.section_key;
  const filter = SECTIONS.some((s) => s.key === q.section) ? q.section : undefined;
  const needle = (q.q ?? "").trim().toLowerCase().slice(0, 80);
  const statusFilter = Object.keys(STATUS).includes(q.status ?? "") ? q.status : undefined;
  const stories = b.stories.filter((s) => !s.deleted_at && (!filter || secKey(s.section_id) === filter) && (!statusFilter || s.editorial_status === statusFilter) && (!needle || s.headline.toLowerCase().includes(needle)));
  const overview = await loadOverview(sb, b.edition.id, b.stories, b.sections, b.requests);
  const panel = await loadEditionPanel(sb, { editionId: b.edition.id, status: b.edition.status, year: (b.edition as { year?: number }).year ?? 0, fallbackBlockers: b.blockers, requests: b.requests });
  const withConsent = panel.dbBlockers && panel.consent.available;   // the migrations 3f and 3g are present: show the full explanation
  const open = (sec?: string) => { const p = new URLSearchParams(); if (sec) p.set("section", sec); if (needle) p.set("q", needle); if (statusFilter) p.set("status", statusFilter); const t = p.toString(); return t ? `/admin/editions/${slug}?${t}` : `/admin/editions/${slug}`; };
  const now = new Date();
  const edApprovals = b.approvals.filter((a) => a.edition_id === b.edition.id && a.story_id === null);
  const approver = canApprove(toActor(admin));
  const sourceChanges = await loadSourceChanges(sb, b.edition.id);
  const openRequests = b.requests.filter((r) => ["pending", "sent", "responded", "expired"].includes(r.request_status));
  const base = `/admin/editions/${slug}`;

  return (
    <main className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8">
      <EditionNav slug={slug} title={b.edition.title} status={b.edition.status} year={(b.edition as { year?: number }).year ?? 0} active="stories" counts={{ openRequests: overview.openRequests, pendingProposals: overview.pendingProposals, ...panel.counts }} />
      <p className="mt-2 text-xs text-muted-teal">Content fingerprint {b.hash.slice(0, 10)}</p>
      <OverviewCards o={overview} slug={slug} />

      {q.msg && <p role="status" className="mt-5 rounded-2xl bg-white p-4 text-sm text-deep-teal ring-1 ring-bright-green">{q.msg}</p>}
      {q.error && <p role="alert" className="mt-5 rounded-2xl border border-tangerine bg-white p-4 text-sm text-deep-teal">{q.error}</p>}
      {protectedEdition && <p className="mt-5 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">This is the protected seed edition. It is read-only here: no editing, approval, publishing or rollback.</p>}

      <div className="mt-6 flex flex-wrap gap-2" aria-label="Section filter">
        <Button asChild size="sm" variant={filter ? "outlineLight" : "primary"}><Link href={open()}>All sections</Link></Button>
        {SECTIONS.map((s2) => <Button key={s2.key} asChild size="sm" variant={filter === s2.key ? "primary" : "outlineLight"}><Link href={open(s2.key)}>{s2.title}</Link></Button>)}
      </div>
      <form method="get" className="mt-3 flex flex-wrap items-center gap-2" role="search" aria-label="Search stories">
        {filter && <input type="hidden" name="section" value={filter} />}
        <input name="q" defaultValue={needle} placeholder="Search headlines" className={`${field} max-w-xs`} aria-label="Search headlines" />
        <select name="status" defaultValue={statusFilter ?? ""} className={`${field} max-w-[14rem]`} aria-label="Filter by status"><option value="">Any status</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <Button type="submit" size="sm" variant="outlineLight">Apply</Button>
      </form>

      <h2 className="mt-8 font-display text-2xl text-deep-teal">Stories ({stories.length})</h2>
      <ul className="mt-3 grid gap-3">
        {stories.length === 0 && <li className="rounded-2xl border border-dashed border-border-mint p-6 text-center text-sm text-muted-teal">No stories in this view.</li>}
        {stories.map((s) => {
          const miss = Array.isArray(s.missing_info) ? s.missing_info.length : 0;
          return (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4 ring-1 ring-border-mint">
              <div className="min-w-0">
                <p className="truncate font-medium text-deep-teal">{s.headline}</p>
                <p className="text-xs text-muted-teal">{SECTIONS.find((x) => x.key === secKey(s.section_id))?.title} · {ORIGIN[s.content_origin] ?? s.content_origin.replace(/_/g, " ")} · source: {sourceLabel(b.sourcesByStory[s.id], s.source_type)}{s.ai_confidence != null ? ` · AI confidence ${Math.round(s.ai_confidence * 100)}%` : ""}</p>
              </div>
              <div className="flex items-center gap-2">
                {miss > 0 && <Badge variant="tangerine">{miss} missing</Badge>}
                {s.image_path && b.cleared[s.image_path] !== true && <Badge variant="tangerine">image not cleared</Badge>}
                <Badge variant={s.editorial_status === "approved" || s.editorial_status === "published" ? "green" : "outline"}>{STATUS[s.editorial_status] ?? s.editorial_status}</Badge>
                <Button asChild size="sm" variant="outlineLight"><Link href={`${base}/stories/${s.id}`}>Open</Link></Button>
              </div>
            </li>
          );
        })}
      </ul>

      <h2 className="mt-10 font-display text-2xl text-deep-teal">Missing-content requests ({openRequests.length} open)</h2>
      <p className="mt-1 text-xs text-muted-teal">Requests are tracked here only. Nothing is sent to Slack.</p>
      <ul className="mt-3 grid gap-3">
        {b.requests.length === 0 && <li className="text-sm text-muted-teal">None.</li>}
        {b.requests.map((r) => (
          <li key={r.id} className="rounded-2xl bg-white p-4 ring-1 ring-border-mint">
            <div className="flex items-center justify-between gap-3"><p className="whitespace-pre-line text-sm text-deep-teal">{r.request_description}</p><Badge variant="outline">{r.request_status.replace(/_/g, " ")}</Badge></div>
            {r.draft_message && <details className="mt-2 text-xs text-muted-teal"><summary>Drafted Slack text (not sent)</summary><pre className="mt-1 whitespace-pre-wrap">{r.draft_message}</pre></details>}
            {r.response_content && <p className="mt-2 rounded-lg bg-mint p-2 text-sm">Received: {r.response_content}</p>}
            {(r.request_status === "pending" || r.request_status === "responded") && (
              <form action={updateRequestAction} className="mt-3 flex flex-wrap items-center gap-2">
                <input type="hidden" name="slug" value={slug} /><input type="hidden" name="requestId" value={r.id} />
                <input name="text" className={`${field} max-w-md`} placeholder={r.request_status === "pending" ? "Paste the information received" : "How was it incorporated?"} />
                {r.request_status === "pending" ? <>
                  <Button type="submit" name="to" value="responded" size="sm">Record response</Button>
                  <Button type="submit" name="to" value="cancelled" size="sm" variant="outlineLight">Cancel</Button>
                </> : <Button type="submit" name="to" value="resolved" size="sm">Mark resolved</Button>}
              </form>
            )}
          </li>
        ))}
      </ul>

      {!protectedEdition && ["draft", "changes_requested"].includes(b.edition.status) && (
        <form action={createStoryAction} className="mt-10 grid max-w-xl gap-2 rounded-2xl bg-white p-4 ring-1 ring-border-mint">
          <input type="hidden" name="slug" value={slug} />
          <h2 className="font-display text-xl text-deep-teal">Add a story</h2>
          <label className="text-sm text-deep-teal">Section
            <select name="section" className={field}>{SECTIONS.map((s) => <option key={s.key} value={s.key}>{s.title}</option>)}</select>
          </label>
          <label className="text-sm text-deep-teal">Headline<input name="headline" required minLength={3} maxLength={140} className={field} /></label>
          <div><Button type="submit" size="sm">Create draft story</Button></div>
        </form>
      )}

      {!protectedEdition && (
        flags.slackIngest() ? (
          <form action={syncFromSlackAction} className="mt-6 max-w-xl">
            <input type="hidden" name="slug" value={slug} />
            <Button type="submit" size="sm" variant="outlineLight">Sync from Slack (read-only)</Button>
            <p className="mt-2 text-xs text-muted-teal">Reads #newsletter-pg only. {flags.dbIngest() ? "New digests become draft stories; thread decisions are applied." : "Dry run: nothing is saved (DB_INGEST_ENABLED is off)."}</p>
          </form>
        ) : <p className="mt-6 text-sm text-muted-teal">Slack sync is switched off (SLACK_INGEST_ENABLED).</p>
      )}

      <h2 className="mt-10 font-display text-2xl text-deep-teal">Final edition review</h2>
      {withConsent ? <BlockerPanel slug={slug} p={panel} heading="Why this edition cannot be approved or published" /> : b.blockers.length > 0 ? (
        <ul className="mt-3 list-disc rounded-2xl bg-white p-5 pl-8 text-sm text-deep-teal ring-1 ring-tangerine">{b.blockers.map((x) => <li key={x}>{x}</li>)}</ul>
      ) : <p className="mt-3 rounded-2xl bg-white p-4 text-sm text-deep-teal ring-1 ring-bright-green">No blockers. The edition can be approved.</p>}

      {!flags.approvals() ? (
        <p className="mt-4 text-sm text-muted-teal">Approval controls are switched off (FEATURE_APPROVALS). They also need the proposed database migration 3.</p>
      ) : !approver.ok ? (
        <p className="mt-4 text-sm text-muted-teal">You can review, but not approve: {approver.message}</p>
      ) : !protectedEdition && (
        <form action={editionDecisionAction} className="mt-4 grid max-w-xl gap-2 rounded-2xl bg-white p-4 ring-1 ring-border-mint">
          <input type="hidden" name="slug" value={slug} />
          <label className="text-sm text-deep-teal">Comment (required to reject or request changes)<textarea name="comment" rows={2} className={field} /></label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="decision" value="approved" size="sm">Approve this exact content</Button>
            <Button type="submit" name="decision" value="changes_requested" size="sm" variant="outlineLight">Request changes</Button>
            <Button type="submit" name="decision" value="rejected" size="sm" variant="outlineLight">Reject</Button>
          </div>
        </form>
      )}

      {flags.notifyQueue() && approver.ok && (
        <form action={requestApprovalAction} className="mt-3 max-w-xl rounded-2xl bg-white p-4 ring-1 ring-border-mint" data-testid="request-approval">
          <input type="hidden" name="slug" value={slug} />
          <p className="text-sm text-muted-teal">Ask for final approval in #newsletter-pg. This only queues the message for this exact draft version. It approves nothing.</p>
          <Button type="submit" size="sm" variant="outlineLight" className="mt-2">Queue approval request</Button>
        </form>
      )}

      {sourceChanges.length > 0 && (
        <section className="mt-10" data-testid="source-changes">
          <h2 className="font-display text-2xl text-deep-teal">Source Messages Changed In Slack</h2>
          <p className="mt-1 text-sm text-muted-teal">These messages were edited or deleted after they were collected. The edition cannot be approved or published until each one has been reviewed.</p>
          <ul className="mt-3 grid gap-2 text-sm">
            {sourceChanges.map((c) => (
              <li key={c.source_id} className="rounded-2xl bg-white p-4 ring-1 ring-border-mint">
                <p className="text-deep-teal"><b>{c.item_ref}</b> {c.headline}: source message was <b>{c.state}</b>{c.acknowledged ? ` (reviewed by ${c.acknowledged_by ?? "an admin"})` : " (not reviewed)"}</p>
                {!c.acknowledged && approver.ok && (
                  <form action={acknowledgeSourceChangeAction} className="mt-2 flex flex-wrap items-end gap-2">
                    <input type="hidden" name="slug" value={slug} /><input type="hidden" name="sourceId" value={c.source_id} />
                    <label className="text-xs text-deep-teal">Note (optional)<input name="note" maxLength={200} className={field} /></label>
                    <Button type="submit" size="sm" variant="outlineLight">Mark as reviewed</Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 className="mt-10 font-display text-2xl text-deep-teal">Approval history</h2>
      <ul className="mt-3 grid gap-2 text-sm">
        {b.approvals.length === 0 && <li className="text-muted-teal">No decisions yet.</li>}
        {b.approvals.map((a) => {
          const isStory = a.story_id !== null;
          const st = isStory ? undefined : approvalState(a, b.hash, b.invalidations, now, b.edition.content_version ?? null);
          return (
            <li key={a.id} className="rounded-xl bg-white p-3 ring-1 ring-border-mint">
              <strong>{a.action.replace(/_/g, " ")}</strong> · {isStory ? "story" : "edition"} · {new Date(a.created_at).toLocaleString("en-IN")} · via {a.channel}{a.slack_user_id ? ` (Slack ${a.slack_user_id})` : ""}
              {st && a.action === "approved" && <Badge className="ml-2" variant={st === "valid" ? "green" : "tangerine"}>{st === "valid" ? "current" : st === "stale" ? "outdated: content changed" : st}</Badge>}
              {a.comments && <span className="block text-muted-teal">“{a.comments}”</span>}
            </li>
          );
        })}
      </ul>

      <h2 className="mt-10 font-display text-2xl text-deep-teal">Publishing</h2>
      {!flags.publishing() ? (
        <p className="mt-3 text-sm text-muted-teal">Publishing is switched off (FEATURE_PUBLISHING). Approval and publishing are separate actions; nothing publishes automatically.</p>
      ) : b.edition.status !== "approved" || protectedEdition || admin.role !== "admin" || edApprovals.length === 0 ? (
        <p className="mt-3 text-sm text-muted-teal">Publishing needs a full admin and an edition in “approved” status with a current approval.</p>
      ) : (
        <form action={publishAction} className="mt-3 grid max-w-xl gap-2 rounded-2xl bg-white p-4 ring-1 ring-tangerine">
          <input type="hidden" name="slug" value={slug} />
          <label className="text-sm text-deep-teal">Type <code>{slug}</code> to confirm<input name="confirm" autoComplete="off" className={field} /></label>
          <Button type="submit" variant="tangerine" size="sm">Publish this edition</Button>
        </form>
      )}
      {flags.publishing() && admin.role === "admin" && (
        <form action={rollbackAction} className="mt-3 flex max-w-xl flex-wrap items-center gap-2">
          <input type="hidden" name="slug" value={slug} />
          <input name="note" className={`${field} max-w-xs`} placeholder="Reason for rollback" />
          <Button type="submit" variant="outlineLight" size="sm">Roll back to previous published edition</Button>
        </form>
      )}
    </main>
  );
}
