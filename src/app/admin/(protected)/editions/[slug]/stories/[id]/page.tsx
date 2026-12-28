import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin/auth";
import { flags } from "@/lib/flags";
import { canApprove, canEditStory } from "@/lib/workflow/editorial";
import { loadBundle, toActor } from "@/lib/workflow/service";
import { clearMediaAction, consentAction, createRequestAction, saveStoryAction, storyDecisionAction, verifySourceAction } from "@/app/admin/editions/actions";

export const dynamic = "force-dynamic";
const field = "w-full rounded-xl border border-border-mint bg-white px-3 py-2 text-sm text-deep-teal";

export default async function StoryAdminPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ msg?: string; error?: string }> }) {
  const { sb, admin } = await requireAdmin();
  const { slug, id } = await params;
  const q = await searchParams;
  const b = await loadBundle(sb, slug);
  const story = b?.stories.find((s) => s.id === id);
  if (!b || !story) notFound();

  const actor = toActor(admin);
  const editable = canEditStory({ actor, editionSlug: b.edition.slug, editionStatus: b.edition.status });
  const approver = canApprove(actor);
  const sources = b.sourcesByStory[story.id] ?? [];
  const missing = (Array.isArray(story.missing_info) ? story.missing_info : []) as { field?: string; why?: string }[];
  const secKey = b.sections.find((s) => s.id === story.section_id)?.section_key;
  const asksConsent = b.consents !== null && story.source_type !== "seed" && (secKey === "students" || secKey === "mentors");
  const consent = b.consents?.[story.id];
  const hasMedia = !!story.image_path;
  const cleared = hasMedia && b.cleared[story.image_path as string] === true;

  return (
    <main className="mx-auto max-w-4xl px-5 py-10 sm:px-8">
      <Link href={`/admin/editions/${slug}`} className="text-sm text-muted-teal underline underline-offset-2">← {b.edition.title}</Link>
      <h1 className="mt-3 font-display text-3xl text-deep-teal">Edit story</h1>
      <p className="mt-1 text-sm text-muted-teal">Status: <Badge variant="outline">{story.editorial_status.replace(/_/g, " ")}</Badge> · origin: {story.content_origin.replace(/_/g, " ")}. Editing an approved story withdraws its approval.</p>
      {q.msg && <p role="status" className="mt-4 rounded-2xl bg-white p-4 text-sm ring-1 ring-bright-green">{q.msg}</p>}
      {q.error && <p role="alert" className="mt-4 rounded-2xl border border-tangerine bg-white p-4 text-sm">{q.error}</p>}
      {!editable.ok && <p className="mt-4 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">{editable.message}</p>}

      <form action={saveStoryAction} className="mt-6 grid gap-4 rounded-3xl bg-white p-5 ring-1 ring-border-mint">
        <input type="hidden" name="slug" value={slug} /><input type="hidden" name="storyId" value={story.id} />
        <fieldset disabled={!editable.ok} className="grid gap-4">
          <label className="text-sm font-medium text-deep-teal">Headline<input name="headline" defaultValue={story.headline} maxLength={140} required className={field} /></label>
          <label className="text-sm font-medium text-deep-teal">Summary<textarea name="short_description" defaultValue={story.short_description ?? ""} rows={3} maxLength={700} className={field} /></label>
          <label className="text-sm font-medium text-deep-teal">Full text<textarea name="full_content" defaultValue={story.full_content ?? ""} rows={6} maxLength={8000} className={field} /></label>
          <label className="text-sm font-medium text-deep-teal">External link<input name="external_url" type="url" defaultValue={story.external_url ?? ""} className={field} /></label>
          <label className="text-sm font-medium text-deep-teal">Image description (alt text)<input name="image_alt" defaultValue={story.image_alt ?? ""} maxLength={300} className={field} /></label>
          <label className="text-sm font-medium text-deep-teal">Internal notes (never public)<textarea name="editorial_notes" defaultValue={story.editorial_notes ?? ""} rows={2} maxLength={2000} className={field} /></label>
          <Button type="submit" size="sm" className="w-fit">Save changes</Button>
        </fieldset>
      </form>

      <h2 className="mt-8 font-display text-2xl text-deep-teal">Sources</h2>
      <ul className="mt-3 grid gap-3">
        {sources.length === 0 && <li className="text-sm text-muted-teal">{story.source_type === "seed" ? "Seed content: no Slack source records." : "No source records are linked to this story yet."}</li>}
        {sources.map((s) => (
          <li key={String(s.id)} className="rounded-2xl bg-white p-4 text-sm ring-1 ring-border-mint">
            <p className="text-muted-teal">{String(s.source_platform ?? "")} · {String(s.source_author ?? "unknown author")} · {s.source_url ? <a className="underline" href={String(s.source_url)} rel="noreferrer noopener" target="_blank">original</a> : "no link"}</p>
            {s.original_content ? <blockquote className="mt-2 whitespace-pre-line border-l-2 border-bright-green pl-3 text-deep-teal">{String(s.original_content)}</blockquote> : null}
            {s.verified_at ? <Badge className="mt-2" variant="green">verified {new Date(String(s.verified_at)).toLocaleDateString("en-IN")}</Badge> : admin.role === "admin" ? (
              <form action={verifySourceAction} className="mt-2 flex flex-wrap gap-2">
                <input type="hidden" name="slug" value={slug} /><input type="hidden" name="storyId" value={story.id} /><input type="hidden" name="sourceId" value={String(s.id)} />
                <input name="note" placeholder="Checked against the original Slack message" className={`${field} max-w-sm`} />
                <Button type="submit" size="sm" variant="outlineLight">Mark verified</Button>
              </form>
            ) : <Badge className="mt-2" variant="tangerine">not verified</Badge>}
          </li>
        ))}
      </ul>

      {hasMedia && (
        <>
          <h2 className="mt-8 font-display text-2xl text-deep-teal">Image clearance</h2>
          <p className="mt-2 text-sm text-muted-teal">{story.image_path} · {cleared ? "cleared for external use" : "not cleared"}</p>
          {admin.role === "admin" && (
            <form action={clearMediaAction} className="mt-2">
              <input type="hidden" name="slug" value={slug} /><input type="hidden" name="storyId" value={story.id} /><input type="hidden" name="path" value={story.image_path as string} />
              <Button type="submit" name="cleared" value={cleared ? "0" : "1"} size="sm" variant="outlineLight">{cleared ? "Remove clearance" : "Confirm permission to publish this image"}</Button>
            </form>
          )}
        </>
      )}

      {asksConsent && (
        <>
          <h2 className="mt-8 font-display text-2xl text-deep-teal">Consent</h2>
          <p className="mt-2 text-sm text-muted-teal">{consent ? `Recorded: ${consent}` : "Not recorded. The edition cannot be approved until the person featured has agreed."}</p>
          {admin.role === "admin" && (
            <form action={consentAction} className="mt-2 flex flex-wrap items-end gap-2">
              <input type="hidden" name="slug" value={slug} /><input type="hidden" name="storyId" value={story.id} />
              {!consent && <label className="text-sm text-deep-teal">Who agreed, and how?<input name="note" required minLength={3} maxLength={500} className={field} /></label>}
              <Button type="submit" name="given" value={consent ? "0" : "1"} size="sm" variant="outlineLight">{consent ? "Withdraw consent" : "Record consent"}</Button>
            </form>
          )}
        </>
      )}

      <h2 className="mt-8 font-display text-2xl text-deep-teal">Missing information</h2>
      {missing.length === 0 ? <p className="mt-2 text-sm text-muted-teal">None recorded.</p> : (
        <>
          <ul className="mt-2 list-disc pl-6 text-sm text-deep-teal">{missing.map((m, i) => <li key={i}>{m.field}: {m.why}</li>)}</ul>
          <form action={createRequestAction} className="mt-3"><input type="hidden" name="slug" value={slug} /><input type="hidden" name="storyId" value={story.id} /><Button type="submit" size="sm" variant="outlineLight">Create missing-content request</Button></form>
        </>
      )}

      <h2 className="mt-8 font-display text-2xl text-deep-teal">Story decision</h2>
      {!flags.approvals() ? <p className="mt-2 text-sm text-muted-teal">Approval controls are switched off (FEATURE_APPROVALS) and need the proposed database migration 3.</p>
        : !approver.ok ? <p className="mt-2 text-sm text-muted-teal">{approver.message}</p>
        : !editable.ok ? null : (
          <form action={storyDecisionAction} className="mt-2 grid max-w-xl gap-2 rounded-2xl bg-white p-4 ring-1 ring-border-mint">
            <input type="hidden" name="slug" value={slug} /><input type="hidden" name="storyId" value={story.id} />
            <label className="text-sm">Comment (required to reject or request changes)<textarea name="comment" rows={2} className={field} /></label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" name="decision" value="approved" size="sm">Approve story</Button>
              <Button type="submit" name="decision" value="changes_requested" size="sm" variant="outlineLight">Request changes</Button>
              <Button type="submit" name="decision" value="rejected" size="sm" variant="outlineLight">Reject</Button>
            </div>
          </form>
        )}
    </main>
  );
}
