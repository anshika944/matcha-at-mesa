import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin/auth";
import { EditionNav } from "@/components/admin/edition-nav";
import { BlockerPanel } from "@/components/admin/blocker-panel";
import { loadBundle } from "@/lib/workflow/service";
import { KIND_LABEL, NEEDS_3G, REASON_TEXT, SCOPES, STATE_LABEL, USES, loadEditionPanel, type ReportRow } from "@/lib/workflow/attestations";
import { attestAction, reattestAction, revokeAction } from "@/app/admin/attestations/actions";

export const dynamic = "force-dynamic";
const field = "w-full rounded-xl border border-border-mint bg-white px-3 py-2 text-sm text-deep-teal";
const EVENT_TEXT: Record<string, string> = { attested: "Recorded", reattested: "Replaced by a new attestation", revoked: "Revoked", flagged_review: "Flagged: the story changed in a way that needs a person to look", returned_valid: "Back to valid: the story matches what was attested again" };
const BADGE: Record<string, "green" | "tangerine" | "outline"> = { valid: "green", missing: "tangerine", revoked: "tangerine", requires_review: "tangerine" };

function Confirm({ text }: { text: string }) {
  return <label className="flex items-start gap-2 text-sm text-deep-teal"><input type="checkbox" name="confirm" value="yes" required className="mt-1" /><span>{text}</span></label>;
}

function Fields({ r, scopes }: { r: ReportRow; scopes: readonly { value: string; label: string }[] }) {
  const photo = r.kind === "photo_clearance";
  return (
    <>
      <label className="text-sm text-deep-teal">Scope
        <select name="scope" defaultValue={r.scope ?? scopes[0].value} className={field}>{scopes.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select>
      </label>
      <label className="text-sm text-deep-teal">Where it will be used
        <select name="use" defaultValue={r.publication_use ?? "newsletter"} className={field}>{USES.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}</select>
      </label>
      <label className="text-sm text-deep-teal">{photo ? "Who or what is pictured" : "Name of the person, as written in the story"}
        <input name="person" required minLength={2} maxLength={80} defaultValue={r.person_label ?? ""} className={field} />
      </label>
      {!photo && <label className="text-sm text-deep-teal">How the story describes them (for example: second year BBA student)
        <input name="attribution" required minLength={3} maxLength={120} defaultValue={r.attribution ?? ""} className={field} />
      </label>}
      <label className="text-sm text-deep-teal">Evidence note: where the consent is recorded (5 to 300 characters, no email addresses or long numbers)
        <input name="evidence" required minLength={5} maxLength={300} className={field} />
      </label>
    </>
  );
}

export default async function ConsentPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ msg?: string; error?: string }> }) {
  const { sb, admin } = await requireAdmin();
  const { slug } = await params; const q = await searchParams;
  const b = await loadBundle(sb, slug); if (!b) notFound();
  const year = (b.edition as { year?: number }).year ?? 0;
  const p = await loadEditionPanel(sb, { editionId: b.edition.id, status: b.edition.status, year, fallbackBlockers: b.blockers, requests: b.requests });
  const full = admin.role === "admin";
  const rows = p.consent.rows;
  const heads = new Map(rows.map((r) => [r.story_id, r.headline]));
  const open = b.edition.status !== "published" && b.edition.status !== "archived";
  return (
    <main className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8">
      <EditionNav slug={slug} title={b.edition.title} status={b.edition.status} year={year} active="consent" counts={{ openRequests: b.requests.filter((r) => ["pending", "sent", "responded", "expired"].includes(r.request_status)).length, ...p.counts }} />
      <p className="mt-4 max-w-3xl text-sm text-muted-teal">Student consent, mentor consent and photo clearance are recorded here by a full admin and nowhere else. A Slack reply never counts. Each record is tied to the person, how they are described, the quotations and the photograph <em>as they are now</em>. If one of those changes, the record moves to <strong>requires review</strong> and the edition cannot be approved or published until a full admin replaces or revokes it. Other edits (wording elsewhere, formatting, punctuation) do not affect it. Nothing on this page sends anything to Slack.</p>
      {q.msg && <p role="status" className="mt-5 rounded-2xl bg-white p-4 text-sm text-deep-teal ring-1 ring-bright-green">{q.msg}</p>}
      {q.error && <p role="alert" className="mt-5 rounded-2xl border border-tangerine bg-white p-4 text-sm text-deep-teal">{q.error}</p>}
      {!p.consent.available && <p role="status" className="mt-5 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">{NEEDS_3G}</p>}
      {!full && <p role="note" className="mt-5 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">You can read this page. Only full admins can record, replace or revoke consent.</p>}

      <BlockerPanel slug={slug} p={p} />

      <h2 className="mt-10 font-display text-2xl text-deep-teal">Consent and clearance ({rows.length})</h2>
      <ul className="mt-3 grid gap-3">
        {p.consent.available && rows.length === 0 && <li className="rounded-2xl border border-dashed border-border-mint p-6 text-center text-sm text-muted-teal">No student story, mentor story or photograph in this edition needs consent.</li>}
        {rows.map((r) => {
          const active = r.state === "valid" || r.state === "requires_review";
          const scopes = r.kind === "photo_clearance" ? ([{ value: "photo", label: "The photograph" }] as const) : SCOPES;
          return (
            <li key={`${r.story_id}-${r.kind}`} data-testid="consent-row" data-state={r.state} data-kind={r.kind} className="rounded-2xl bg-white p-4 ring-1 ring-border-mint">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium text-deep-teal">{r.headline} <span className="text-sm font-normal text-muted-teal">· {KIND_LABEL[r.kind]}</span></p>
                <Badge variant={BADGE[r.state]}>{STATE_LABEL[r.state]}</Badge>
              </div>
              {r.state === "missing" && <p className="mt-2 text-sm text-deep-teal">No {KIND_LABEL[r.kind].toLowerCase()} has been recorded for this story. The edition cannot be approved while this story is approved without it.</p>}
              {r.state === "revoked" && <p className="mt-2 text-sm text-deep-teal">Revoked {r.revoked_at ? new Date(r.revoked_at).toLocaleString("en-IN") : ""}{r.revoked_by ? ` by ${r.revoked_by}` : ""}{r.revoked_reason ? `: ${r.revoked_reason}` : ""}. Record it again if the person confirms.</p>}
              {r.state === "requires_review" && <div className="mt-2 text-sm text-deep-teal"><p>This record no longer matches the story:</p><ul className="list-disc pl-6">{r.reasons.map((x) => <li key={x}>{REASON_TEXT[x] ?? x}</li>)}</ul><p className="mt-1">Check the story, then replace the record (if consent still holds) or revoke it.</p></div>}
              {r.attestation_id && (
                <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  <div><dt className="inline text-muted-teal">Person: </dt><dd className="inline">{r.person_label ?? "not recorded"}</dd></div>
                  {r.kind !== "photo_clearance" && <div><dt className="inline text-muted-teal">Described as: </dt><dd className="inline">{r.attribution ?? "not recorded"}</dd></div>}
                  <div><dt className="inline text-muted-teal">Scope: </dt><dd className="inline">{[...SCOPES, { value: "photo", label: "The photograph" }].find((s) => s.value === r.scope)?.label ?? r.scope}</dd></div>
                  <div><dt className="inline text-muted-teal">Use: </dt><dd className="inline">{USES.find((u) => u.value === r.publication_use)?.label ?? "not recorded"}</dd></div>
                  <div><dt className="inline text-muted-teal">Recorded by: </dt><dd className="inline">{r.attested_by ?? "unknown"}, {r.attested_at ? new Date(r.attested_at).toLocaleString("en-IN") : ""}</dd></div>
                  <div><dt className="inline text-muted-teal">Version: </dt><dd className="inline">{r.version_no ?? "legacy"}{r.bound_hash ? ` · content ${r.bound_hash.slice(0, 8)}` : ""}</dd></div>
                  <div className="sm:col-span-2"><dt className="inline text-muted-teal">Evidence: </dt><dd className="inline">{r.evidence_note}</dd></div>
                </dl>
              )}
              {full && open && (
                <div className="mt-3 grid gap-2">
                  {!active && (
                    <details><summary className="cursor-pointer text-sm font-semibold text-deep-teal">Record {KIND_LABEL[r.kind].toLowerCase()}</summary>
                      <form action={attestAction} className="mt-2 grid max-w-xl gap-2">
                        <input type="hidden" name="slug" value={slug} /><input type="hidden" name="storyId" value={r.story_id} /><input type="hidden" name="kind" value={r.kind} />
                        <Fields r={{ ...r, scope: null, publication_use: null }} scopes={scopes} />
                        <Confirm text="I have seen the evidence and I confirm this consent was given for the story as it is written now." />
                        <div><Button type="submit" size="sm">Record</Button></div>
                      </form>
                    </details>
                  )}
                  {active && r.attestation_id && (
                    <>
                      <details><summary className="cursor-pointer text-sm font-semibold text-deep-teal">Replace with a new record</summary>
                        <form action={reattestAction} className="mt-2 grid max-w-xl gap-2">
                          <input type="hidden" name="slug" value={slug} /><input type="hidden" name="attestationId" value={r.attestation_id} />
                          <Fields r={r} scopes={scopes} />
                          <Confirm text="I have re-checked the story and the evidence, and I confirm consent still covers the story as it is written now." />
                          <div><Button type="submit" size="sm">Replace record</Button></div>
                        </form>
                      </details>
                      <details><summary className="cursor-pointer text-sm font-semibold text-deep-teal">Revoke</summary>
                        <form action={revokeAction} className="mt-2 grid max-w-xl gap-2">
                          <input type="hidden" name="slug" value={slug} /><input type="hidden" name="attestationId" value={r.attestation_id} />
                          <label className="text-sm text-deep-teal">Reason<input name="reason" required minLength={3} maxLength={200} className={field} /></label>
                          <Confirm text="I confirm this consent is withdrawn. Any approval of this edition will be withdrawn too." />
                          <div><Button type="submit" size="sm" variant="outlineLight">Revoke</Button></div>
                        </form>
                      </details>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <h2 className="mt-10 font-display text-2xl text-deep-teal">History</h2>
      <p className="mt-1 text-xs text-muted-teal">Every record, replacement, revocation and change of review state, newest first. Story text is never stored here.</p>
      <div className="mt-3 overflow-x-auto rounded-2xl bg-white ring-1 ring-border-mint">
        <table className="w-full min-w-[34rem] text-left text-sm" data-testid="consent-history">
          <thead className="text-xs uppercase tracking-wider text-muted-teal"><tr><th className="p-3">When</th><th className="p-3">Story</th><th className="p-3">What happened</th><th className="p-3">By</th></tr></thead>
          <tbody>
            {p.consent.events.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-muted-teal">Nothing recorded yet.</td></tr>}
            {p.consent.events.map((e) => (
              <tr key={e.id} className="border-t border-border-mint">
                <td className="p-3">{new Date(e.created_at).toLocaleString("en-IN")}</td><td className="p-3">{heads.get(e.story_id) ?? "Story"}</td>
                <td className="p-3">{EVENT_TEXT[e.event] ?? e.event}{e.reasons.length > 0 ? `: ${e.reasons.map((x) => REASON_TEXT[x] ?? x).join("; ")}` : ""}</td>
                <td className="p-3">{e.actor ?? "automatic"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
