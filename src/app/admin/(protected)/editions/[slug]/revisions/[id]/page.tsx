import Link from "next/link";
import { notFound } from "next/navigation";
import { acceptRevisionAction, discardRevisionAction } from "@/app/admin/revisions/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin/auth";
import { EditionNav } from "@/components/admin/edition-nav";
import { loadNavCounts } from "@/lib/workflow/attestations";
import { SECTIONS } from "@/lib/newsletter/sections";
import { FIELD_TITLE, REVISION_FIELDS, REVISION_STATUS_LABEL, type DiffPart, type RevisionField } from "@/lib/workflow/revision-diff";
import { canDecideRevisions, FIELD_NAME, loadRevisionDetail, normaliseFields } from "@/lib/workflow/revisions";

export const dynamic = "force-dynamic";
const ACTION: Record<string, string> = { revision_accepted: "Accepted", revision_discarded: "Discarded", revision_stale_refused: "Stale proposal refused" };

function Diff({ parts }: { parts: DiffPart[] }) {
  return <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{parts.map((p, i) => p.kind === "same" ? <span key={i}>{p.text}</span> : p.kind === "del" ? <del key={i} className="bg-tangerine/20 text-deep-teal">{p.text}</del> : <ins key={i} className="bg-mint text-deep-teal no-underline">{p.text}</ins>)}</p>;
}
const Text = ({ v }: { v: string | null }) => v && v.trim() ? <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{v}</p> : <p className="text-sm italic text-muted-teal">(empty)</p>;

export default async function RevisionReviewPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ msg?: string; error?: string; step?: string; fields?: string | string[]; view?: string }> }) {
  const { sb, admin } = await requireAdmin();
  const { slug, id } = await params; const q = await searchParams;
  const d = await loadRevisionDetail(sb, slug, id);
  if (!d) notFound();
  const { revision: r, story, fields, explanation: ex, edition: ed } = d;
  const allowed = canDecideRevisions(admin).ok;
  const proposed = r.status === "proposed";
  const stale = proposed && d.current === false;
  const blocked = d.closed || d.protectedEdition;
  const changedFields = fields.filter((f) => f.changed).map((f) => f.field);
  const emptyFields = fields.filter((f) => (f.proposed ?? "").trim() === "").map((f) => f.field);
  const chosen = normaliseFields(([] as string[]).concat(q.fields ?? [])).filter((f) => changedFields.includes(f) && !emptyFields.includes(f));
  const step = allowed && proposed && !stale && !blocked ? q.step : undefined;
  const unified = q.view === "unified";
  const viewHref = (v: string) => `?view=${v}`;
  const sectionTitle = SECTIONS.find((s) => s.key === d.sectionKey)?.title ?? "—";

  return (
    <main className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8">
      <EditionNav slug={slug} title={ed.title} status={ed.status} year={ed.year} active="revisions" counts={await loadNavCounts(sb, ed.id)} />
      <Link href={`/admin/editions/${slug}/revisions`} className="mt-4 inline-block text-sm text-muted-teal underline underline-offset-2">← All revisions</Link>
      <h2 className="mt-2 font-display text-2xl text-deep-teal">{story.headline}</h2>
      <p className="mt-1 text-sm text-muted-teal">{sectionTitle} · revision {r.revision_no ?? "–"} · created {new Date(r.created_at).toLocaleString("en-IN")} · <Badge variant={r.status === "accepted" ? "green" : proposed ? "tangerine" : "outline"}>{REVISION_STATUS_LABEL[r.status] ?? r.status}</Badge></p>

      {q.msg && <p role="status" data-testid="flash-ok" className="mt-4 rounded-2xl border border-border-mint bg-mint p-3 text-sm text-deep-teal">{q.msg}</p>}
      {q.error && <p role="alert" data-testid="flash-error" className="mt-4 rounded-2xl border border-tangerine bg-white p-3 text-sm text-deep-teal">{q.error}</p>}
      {stale && <p role="alert" data-testid="stale-warning" className="mt-4 rounded-2xl border border-tangerine bg-white p-3 text-sm text-deep-teal"><strong>This proposal is out of date.</strong> The story was edited after it was written, so accepting could overwrite that edit. Accepting is disabled. You can discard it; a newer proposal is created once new answers arrive.</p>}
      {blocked && <p role="note" className="mt-4 rounded-2xl border border-border-mint bg-white p-3 text-sm text-muted-teal">{d.protectedEdition ? "This edition is protected: revisions cannot be accepted here." : "This edition is published or archived, so revisions can no longer be accepted."}</p>}
      {!allowed && proposed && <p role="note" className="mt-4 rounded-2xl border border-border-mint bg-white p-3 text-sm text-muted-teal">You can read this proposal. Only a full admin can accept or discard it; the database enforces this too.</p>}

      <section className="mt-6 grid gap-3 md:grid-cols-2" aria-label="What changed and why">
        <div className="rounded-2xl bg-white p-4 ring-1 ring-border-mint">
          <h3 className="font-medium text-deep-teal">Answers used</h3>
          {ex.answersUsed.length === 0 ? <p className="mt-1 text-sm text-muted-teal">No clarification answers fed this proposal.</p> :
            <ul className="mt-2 grid gap-1 text-sm">{ex.answersUsed.map((a, i) => <li key={i}><span className="text-muted-teal">{FIELD_NAME[a.field] ?? a.field}:</span> <span className="rounded-lg bg-mint px-2 py-0.5">{a.value}</span></li>)}</ul>}
          <p className="mt-2 text-xs text-muted-teal">Answers were validated and recorded from the #newsletter-pg thread. Consent and photo clearance are never taken from Slack.</p>
        </div>
        <div className="rounded-2xl bg-white p-4 ring-1 ring-border-mint">
          <h3 className="font-medium text-deep-teal">Gaps</h3>
          <ul className="mt-2 grid gap-1 text-sm">
            <li>Closed: {ex.closed.length ? ex.closed.map((f) => FIELD_NAME[f] ?? f).join(", ") : "none"}</li>
            <li>Still missing: {ex.stillMissing.length ? ex.stillMissing.map((f) => FIELD_NAME[f] ?? f).join(", ") : "none"}</li>
            {ex.newlyMissing.length > 0 && <li>Newly missing: {ex.newlyMissing.map((f) => FIELD_NAME[f] ?? f).join(", ")}</li>}
          </ul>
          {ex.warnings.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-muted-teal">{ex.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
        </div>
      </section>

      <div className="mt-6 flex items-center gap-2 text-sm" aria-label="Diff layout">
        <span className="text-muted-teal">Layout:</span>
        <Link href={viewHref("side")} aria-current={!unified ? "true" : undefined} className={`rounded-full px-3 py-1 ${!unified ? "bg-deep-teal text-white" : "bg-white ring-1 ring-border-mint"}`}>Side by side</Link>
        <Link href={viewHref("unified")} aria-current={unified ? "true" : undefined} className={`rounded-full px-3 py-1 ${unified ? "bg-deep-teal text-white" : "bg-white ring-1 ring-border-mint"}`}>Unified</Link>
      </div>

      {step === "accept" ? (
        <section aria-label="Confirm acceptance" className="mt-6 rounded-2xl border-2 border-deep-teal bg-white p-5" data-testid="confirm-accept">
          <h3 className="font-display text-xl text-deep-teal">Confirm: apply {chosen.length} field{chosen.length === 1 ? "" : "s"}?</h3>
          {chosen.length === 0 ? <p className="mt-2 text-sm text-muted-teal">No fields selected. Go back and tick at least one changed field.</p> : <>
            <ul className="mt-3 grid gap-1 text-sm">{chosen.map((f) => <li key={f}><strong>{FIELD_TITLE[f]}</strong> will be replaced by the proposed text. Fields you did not tick stay exactly as they are now.</li>)}</ul>
            <p className="mt-3 text-sm text-muted-teal">The original AI draft and the current text stay in history. If the live text changes, any approval of this story is withdrawn and it needs re-approval. Nothing is published or posted to Slack.</p>
            <form action={acceptRevisionAction} className="mt-4 flex flex-wrap gap-2">
              <input type="hidden" name="slug" value={slug} /><input type="hidden" name="revisionId" value={r.id} /><input type="hidden" name="confirm" value="accept" />
              {chosen.map((f) => <input key={f} type="hidden" name="fields" value={f} />)}
              <Button type="submit" variant="primary" data-testid="confirm-accept-submit">Yes, apply selected fields</Button>
              <Link href="?" className="rounded-full px-4 py-2 text-sm ring-1 ring-border-mint">Cancel</Link>
            </form></>}
          {chosen.length === 0 && <Link href="?" className="mt-3 inline-block rounded-full px-4 py-2 text-sm ring-1 ring-border-mint">Back</Link>}
        </section>
      ) : step === "discard" ? (
        <section aria-label="Confirm discard" className="mt-6 rounded-2xl border-2 border-deep-teal bg-white p-5" data-testid="confirm-discard">
          <h3 className="font-display text-xl text-deep-teal">Confirm: discard this proposal?</h3>
          <p className="mt-2 text-sm text-muted-teal">The story is not changed. The proposal stays in history marked as discarded.</p>
          <form action={discardRevisionAction} className="mt-4 grid max-w-xl gap-3">
            <input type="hidden" name="slug" value={slug} /><input type="hidden" name="revisionId" value={r.id} /><input type="hidden" name="confirm" value="discard" />
            <label className="text-sm">Reason (optional, kept in history)<textarea name="reason" maxLength={500} rows={2} className="mt-1 w-full rounded-xl border border-border-mint p-2" /></label>
            <div className="flex gap-2"><Button type="submit" variant="tangerine" data-testid="confirm-discard-submit">Yes, discard</Button><Link href="?" className="rounded-full px-4 py-2 text-sm ring-1 ring-border-mint">Cancel</Link></div>
          </form>
        </section>
      ) : null}

      <form method="get" className="mt-6">
        <input type="hidden" name="step" value="accept" />{unified && <input type="hidden" name="view" value="unified" />}
        <ul className="grid gap-4">
          {REVISION_FIELDS.map((f: RevisionField) => {
            const v = fields.find((x) => x.field === f)!;
            return (
              <li key={f} className="rounded-2xl bg-white p-4 ring-1 ring-border-mint" data-field={f} data-changed={v.changed}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium text-deep-teal">{v.title}</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    {v.adminEdited && <Badge variant="outline">admin-edited since AI draft</Badge>}
                    {v.changed ? <Badge variant="tangerine">proposal differs</Badge> : <Badge variant="outline">unchanged</Badge>}
                    {allowed && proposed && !stale && !blocked && v.changed && (v.proposed ?? "").trim() !== "" && <label className="flex items-center gap-1 text-sm"><input type="checkbox" name="fields" value={f} defaultChecked={chosen.includes(f)} /> Apply</label>}
                    {allowed && proposed && !stale && !blocked && v.changed && (v.proposed ?? "").trim() === "" && <span className="text-xs text-muted-teal" data-testid="empty-proposal">The proposal has no text for this field, so it cannot be applied (it would erase the current text).</span>}
                  </div>
                </div>
                {unified ? <div className="mt-3"><Diff parts={v.diff} /></div> : (
                  <div className="mt-3 grid gap-3 md:grid-cols-3">
                    <div><p className="mb-1 text-xs uppercase tracking-wider text-muted-teal">Original (AI draft)</p><Text v={v.original} /></div>
                    <div><p className="mb-1 text-xs uppercase tracking-wider text-muted-teal">Current{v.adminEdited ? " (admin-edited)" : ""}</p><Text v={v.current} /></div>
                    <div><p className="mb-1 text-xs uppercase tracking-wider text-muted-teal">Proposed</p>{v.changed ? <Diff parts={v.diff.filter((p) => p.kind !== "del")} /> : <Text v={v.proposed} />}</div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {allowed && proposed && !stale && !blocked && !step && (
          <div className="mt-5 flex flex-wrap gap-2">
            <Button type="submit" variant="primary" data-testid="review-accept" disabled={changedFields.length === 0}>Review and accept selected…</Button>
            <Link href={`?step=discard${unified ? "&view=unified" : ""}`} className="rounded-full px-5 py-2.5 text-sm font-semibold ring-1 ring-tangerine" data-testid="review-discard">Discard proposal…</Link>
          </div>
        )}
        {allowed && proposed && stale && !blocked && !step && <div className="mt-5"><Link href="?step=discard" className="rounded-full px-5 py-2.5 text-sm font-semibold ring-1 ring-tangerine">Discard proposal…</Link></div>}
      </form>
      {allowed && proposed && stale && q.step === "discard" && !blocked && (
        <section aria-label="Confirm discard" className="mt-6 rounded-2xl border-2 border-deep-teal bg-white p-5" data-testid="confirm-discard">
          <h3 className="font-display text-xl text-deep-teal">Confirm: discard this out-of-date proposal?</h3>
          <form action={discardRevisionAction} className="mt-4 grid max-w-xl gap-3">
            <input type="hidden" name="slug" value={slug} /><input type="hidden" name="revisionId" value={r.id} /><input type="hidden" name="confirm" value="discard" />
            <label className="text-sm">Reason (optional)<textarea name="reason" maxLength={500} rows={2} className="mt-1 w-full rounded-xl border border-border-mint p-2" /></label>
            <div className="flex gap-2"><Button type="submit" variant="tangerine" data-testid="confirm-discard-submit">Yes, discard</Button><Link href="?" className="rounded-full px-4 py-2 text-sm ring-1 ring-border-mint">Cancel</Link></div>
          </form>
        </section>
      )}

      <section className="mt-10" aria-label="History">
        <h3 className="font-display text-xl text-deep-teal">History for this story</h3>
        <ul className="mt-3 grid gap-2 text-sm">
          {d.siblings.map((s) => <li key={s.id} className="rounded-xl bg-white p-3 ring-1 ring-border-mint">Revision {s.revision_no ?? "–"} · {REVISION_STATUS_LABEL[s.status] ?? s.status} · {new Date(s.created_at).toLocaleString("en-IN")}{s.id === r.id ? " (this one)" : <> · <Link className="underline" href={`/admin/editions/${slug}/revisions/${s.id}`}>open</Link></>}</li>)}
          {d.audit.map((a) => <li key={a.id} className="rounded-xl bg-mint/40 p-3">{ACTION[a.action] ?? a.action} · {new Date(a.created_at).toLocaleString("en-IN")}{Array.isArray(a.detail?.fields) ? ` · fields: ${(a.detail.fields as string[]).join(", ")}` : ""}</li>)}
        </ul>
      </section>
    </main>
  );
}
