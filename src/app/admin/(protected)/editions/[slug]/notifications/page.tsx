import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin/auth";
import { EditionNav } from "@/components/admin/edition-nav";
import { BlockerPanel } from "@/components/admin/blocker-panel";
import { loadBundle } from "@/lib/workflow/service";
import { ERROR_TEXT, NEEDS_3G, loadEditionPanel } from "@/lib/workflow/attestations";
import { reconcileAction } from "@/app/admin/attestations/actions";

export const dynamic = "force-dynamic";
const field = "w-full rounded-xl border border-border-mint bg-white px-3 py-2 text-sm text-deep-teal";
const ACTION_TEXT: Record<string, string> = { confirmed_delivered: "Confirmed delivered", confirmed_not_delivered: "Confirmed not delivered, requeued once" };

export default async function NotificationsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ msg?: string; error?: string }> }) {
  const { sb, admin } = await requireAdmin();
  const { slug } = await params; const q = await searchParams;
  const b = await loadBundle(sb, slug); if (!b) notFound();
  const year = (b.edition as { year?: number }).year ?? 0;
  const p = await loadEditionPanel(sb, { editionId: b.edition.id, status: b.edition.status, year, fallbackBlockers: b.blockers, requests: b.requests });
  const n = p.notifications;
  const full = admin.role === "admin";
  return (
    <main className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8">
      <EditionNav slug={slug} title={b.edition.title} status={b.edition.status} year={year} active="notifications" counts={{ openRequests: b.requests.filter((r) => ["pending", "sent", "responded", "expired"].includes(r.request_status)).length, ...p.counts }} />
      <p className="mt-4 max-w-3xl text-sm text-muted-teal">A notification has an <strong>unknown outcome</strong> when the sender could not tell whether Slack received it. The sender never retries these on its own, so a message is never sent twice by accident. A full admin looks in the #newsletter-pg thread and records what happened. This page sends nothing to Slack.</p>
      {q.msg && <p role="status" className="mt-5 rounded-2xl bg-white p-4 text-sm text-deep-teal ring-1 ring-bright-green">{q.msg}</p>}
      {q.error && <p role="alert" className="mt-5 rounded-2xl border border-tangerine bg-white p-4 text-sm text-deep-teal">{q.error}</p>}
      {!n.available && <p role="status" className="mt-5 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">{NEEDS_3G}</p>}
      {!full && <p role="note" className="mt-5 rounded-2xl border border-border-mint bg-white p-4 text-sm text-muted-teal">You can read this page. Only full admins can record what happened.</p>}

      <BlockerPanel slug={slug} p={p} />

      <h2 className="mt-10 font-display text-2xl text-deep-teal">Unknown outcome ({n.unknown.length})</h2>
      <ul className="mt-3 grid gap-3">
        {n.available && n.unknown.length === 0 && <li className="rounded-2xl border border-dashed border-border-mint p-6 text-center text-sm text-muted-teal">No notification is waiting for a decision.</li>}
        {n.unknown.map((o) => (
          <li key={o.id} data-testid="ambiguous-row" className="rounded-2xl bg-white p-4 ring-1 ring-tangerine">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-deep-teal">Digest {o.digest_id}</p>
              <Badge variant="tangerine">{o.last_error_code ? ERROR_TEXT[o.last_error_code] ?? "unknown outcome" : "unknown outcome"}</Badge>
            </div>
            <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              <div><dt className="inline text-muted-teal">Thread reference: </dt><dd className="inline">{o.thread_ts} in the newsletter channel</dd></div>
              <div><dt className="inline text-muted-teal">Digest started: </dt><dd className="inline">{n.digests[o.digest_id]?.root_ts ?? o.thread_ts}</dd></div>
              <div><dt className="inline text-muted-teal">Send attempts: </dt><dd className="inline">{o.attempts} of 5</dd></div>
              <div><dt className="inline text-muted-teal">Attempt began: </dt><dd className="inline">{o.claimed_at ? new Date(o.claimed_at).toLocaleString("en-IN") : "not recorded"}</dd></div>
            </dl>
            <details className="mt-2 text-sm"><summary className="cursor-pointer text-muted-teal">Message text that was being sent</summary><pre className="mt-1 whitespace-pre-wrap rounded-lg bg-mint p-2">{o.body}</pre></details>
            {full && (
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <form action={reconcileAction} className="grid gap-2 rounded-xl p-3 ring-1 ring-border-mint">
                  <input type="hidden" name="slug" value={slug} /><input type="hidden" name="outboxId" value={o.id} /><input type="hidden" name="outcome" value="delivered" />
                  <h3 className="text-sm font-semibold text-deep-teal">I found it in the thread</h3>
                  <label className="text-sm text-deep-teal">Slack timestamp of the message (for example 1800000001.000100)<input name="slackTs" required pattern="[0-9]{10}\.[0-9]{6}" className={field} /></label>
                  <label className="text-sm text-deep-teal">Note (optional)<input name="note" maxLength={200} className={field} /></label>
                  <label className="flex items-start gap-2 text-sm text-deep-teal"><input type="checkbox" name="confirm" value="yes" required className="mt-1" /><span>I looked in the thread and this message is there. Do not send it again.</span></label>
                  <div><Button type="submit" size="sm">Confirm delivered</Button></div>
                </form>
                {o.requeued ? (
                  <div className="rounded-xl p-3 ring-1 ring-border-mint text-sm text-deep-teal"><h3 className="font-semibold">Requeue</h3><p className="mt-1">This message was already requeued once and failed again, so it cannot be requeued a second time. If it is not in the thread, cancel the request on the Clarifications tab instead.</p></div>
                ) : (
                  <form action={reconcileAction} className="grid gap-2 rounded-xl p-3 ring-1 ring-border-mint">
                    <input type="hidden" name="slug" value={slug} /><input type="hidden" name="outboxId" value={o.id} /><input type="hidden" name="outcome" value="not_delivered" />
                    <h3 className="text-sm font-semibold text-deep-teal">It is not in the thread (send once more)</h3>
                    <label className="text-sm text-deep-teal">What did you check? (required)<input name="note" required minLength={5} maxLength={200} className={field} /></label>
                    <label className="flex items-start gap-2 text-sm text-deep-teal"><input type="checkbox" name="confirm" value="yes" required className="mt-1" /><span>I looked in the thread and this message is not there. Allow the sender to try once more. This can only be done once.</span></label>
                    <div><Button type="submit" size="sm" variant="outlineLight">Confirm not delivered</Button></div>
                  </form>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      <h2 className="mt-10 font-display text-2xl text-deep-teal">Reconciliation history</h2>
      <div className="mt-3 overflow-x-auto rounded-2xl bg-white ring-1 ring-border-mint">
        <table className="w-full min-w-[34rem] text-left text-sm" data-testid="reconcile-history">
          <thead className="text-xs uppercase tracking-wider text-muted-teal"><tr><th className="p-3">When</th><th className="p-3">What was recorded</th><th className="p-3">Slack timestamp</th><th className="p-3">By</th><th className="p-3">Note</th></tr></thead>
          <tbody>
            {n.history.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-muted-teal">Nothing has been reconciled yet.</td></tr>}
            {n.history.map((h) => <tr key={h.id} className="border-t border-border-mint"><td className="p-3">{new Date(h.created_at).toLocaleString("en-IN")}</td><td className="p-3">{ACTION_TEXT[h.action] ?? h.action}</td><td className="p-3">{h.slack_ts ?? "–"}</td><td className="p-3">{h.actor ?? "unknown"}</td><td className="p-3">{h.note ?? "–"}</td></tr>)}
          </tbody>
        </table>
      </div>
    </main>
  );
}
