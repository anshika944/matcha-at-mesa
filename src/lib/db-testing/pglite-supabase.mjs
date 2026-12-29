// TEST-ONLY. A tiny subset of the supabase-js query builder implemented over PGlite, so the project's real
// service code (src/lib/workflow/service.ts, src/lib/pipeline/*) runs against the real migrations, roles and RLS.
// Each call executes as `role` (anon | authenticated | service_role) with auth.uid() = userId.
const ident = (s) => { if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error(`bad identifier ${s}`); return `"${s}"`; };
const enc = (v) => (v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) ? JSON.stringify(v) : v);

export function pgliteSupabase(db, { role = "service_role", userId = null } = {}) {
  async function run(sql, params) {
    await db.exec(`set role ${role}`);
    await db.exec(`select set_config('request.jwt.claim.sub','${userId ?? ""}',false)`);
    try { return { rows: (await db.query(sql, params)).rows, error: null }; }
    catch (e) { return { rows: null, error: { code: e.code ?? "XX000", message: String(e.message) } }; }
    finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false)`); }
  }

  class Q {
    constructor(table) { this.t = table; this.op = "select"; this.cols = "*"; this.where = []; this.params = []; this.ord = ""; this.lim = ""; this.ret = false; this.mode = "many"; }
    select(cols = "*") { if (/\(/.test(cols)) throw new Error("embedded selects are not supported by the test adapter"); if (this.op === "select") this.cols = cols; else this.ret = cols; return this; }
    insert(rows) { this.op = "insert"; this.rows = Array.isArray(rows) ? rows : [rows]; return this; }
    update(patch) { this.op = "update"; this.patch = patch; return this; }
    delete() { this.op = "delete"; return this; }
    eq(c, v) { this.params.push(enc(v)); this.where.push(`${ident(c)} = $${this.params.length}`); return this; }
    in(c, arr) { if (!arr.length) { this.where.push("false"); return this; } const ph = arr.map((v) => { this.params.push(enc(v)); return `$${this.params.length}`; }); this.where.push(`${ident(c)} in (${ph.join(",")})`); return this; }
    is(c, v) { if (v !== null) throw new Error("only is(col, null)"); this.where.push(`${ident(c)} is null`); return this; }
    or(expr) { const parts = expr.split(",").map((p) => { const [c, op, ...rest] = p.split("."); if (op !== "eq") throw new Error("or(): only eq"); this.params.push(rest.join(".")); return `${ident(c)} = $${this.params.length}`; }); this.where.push(`(${parts.join(" or ")})`); return this; }
    order(c, { ascending = true } = {}) { this.ord = ` order by ${ident(c)} ${ascending ? "asc" : "desc"}`; return this; }
    limit(n) { this.lim = ` limit ${Number(n)}`; return this; }
    maybeSingle() { this.mode = "maybe"; return this; }
    single() { this.mode = "single"; return this; }
    then(res, rej) { return this.exec().then(res, rej); }
    async exec() {
      const w = this.where.length ? ` where ${this.where.join(" and ")}` : "";
      let sql, params = this.params;
      if (this.op === "select") sql = `select ${this.cols === "*" ? "*" : this.cols.split(",").map((c) => ident(c.trim())).join(",")} from public.${ident(this.t)}${w}${this.ord}${this.lim}`;
      else if (this.op === "insert") {
        const keys = Object.keys(this.rows[0]); params = []; const tuples = this.rows.map((r) => `(${keys.map((k) => { params.push(Array.isArray(r[k]) ? r[k] : enc(r[k])); return `$${params.length}`; }).join(",")})`);
        sql = `insert into public.${ident(this.t)} (${keys.map(ident).join(",")}) values ${tuples.join(",")}${this.ret ? " returning *" : ""}`;
      } else if (this.op === "update") {
        const keys = Object.keys(this.patch); const base = this.params.length; const sets = keys.map((k, i) => `${ident(k)} = $${base + i + 1}`);
        params = [...this.params, ...keys.map((k) => (Array.isArray(this.patch[k]) ? this.patch[k] : enc(this.patch[k])))];
        sql = `update public.${ident(this.t)} set ${sets.join(",")}${w}${this.ret ? " returning *" : ""}`;
      } else sql = `delete from public.${ident(this.t)}${w}${this.ret ? " returning *" : ""}`;
      const r = await run(sql, params);
      if (r.error) return { data: null, error: r.error };
      const wantsRows = this.op === "select" || this.ret;
      let data = wantsRows ? r.rows : null;
      if (wantsRows && this.mode !== "many") {
        if (data.length > 1) return { data: null, error: { code: "PGRST116", message: "multiple rows" } };
        if (data.length === 0) return this.mode === "single" ? { data: null, error: { code: "PGRST116", message: "no rows" } } : { data: null, error: null };
        data = data[0];
      }
      return { data, error: null };
    }
  }
  return {
    from: (t) => new Q(t),
    async rpc(name, args = {}) {
      const keys = Object.keys(args);
      const r = await run(`select public.${ident(name)}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(",")}) as r`, keys.map((k) => enc(args[k])));
      return r.error ? { data: null, error: r.error } : { data: r.rows[0].r, error: null };
    },
  };
}

/** Pipeline store over PGlite, calling the same RPCs the Supabase store calls (as service_role). */
export function pgliteStore(db, { pending = false } = {}) {
  const sb = pgliteSupabase(db, { role: "service_role" });
  const ok = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data; };
  const q = async (sql, params = []) => { await db.exec("set role service_role"); try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); } };
  return {
    async knownDigestIds() { return new Set((await q("select digest_id from public.slack_digests where ingest_status='drafted'")).map((r) => r.digest_id)); },
    async knownSourceKeys() { return new Map((await q("select s.source_key, d.digest_id from public.digest_item_sources s join public.digest_items i on i.id=s.item_id join public.slack_digests d on d.id=i.digest_row_id where d.ingest_status='drafted'")).map((r) => [r.source_key, r.digest_id])); },
    async ingest(p) { return { status: ok(await sb.rpc("ingest_digest", { p }), "ingest_digest").status }; },
    async createDrafts(p) { return ok(await sb.rpc("create_drafts", { p }), "create_drafts"); },
    ...(pending ? { async pendingDigests() { return ok(await sb.rpc("pending_digests"), "pending_digests"); } } : {}),   // this and the next five need migration 3f
    async collectState() { return ok(await sb.rpc("collect_state"), "collect_state"); },
    async knownSources(keys) { return ok(await sb.rpc("known_sources", { p_keys: keys }), "known_sources"); },
    async reviewState() { return ok(await sb.rpc("review_state"), "review_state"); },
    async recordCard(c) { ok(await sb.rpc("record_card", { p: c }), "record_card"); },
    async applyClick(c) { return ok(await sb.rpc("apply_review_click", { p: c }), "apply_review_click"); },
    async channels() { return ok(await sb.rpc("channel_settings"), "channel_settings"); },                                          // these two need migration 3h
    async saveChannels(p) { return ok(await sb.rpc("save_channels", { p }), "save_channels"); },
    async rewriteWork(storyId) { return ok(await sb.rpc("refine_work", { p_story: storyId ?? null }), "refine_work"); },                // these three need migration 3g
    async applyRewrite(p) { return ok(await sb.rpc("apply_rewrite", { p }), "apply_rewrite"); },
    async rewriteFailed(approvalId, code) { ok(await sb.rpc("record_rewrite_failure", { p_approval: approvalId, p_code: code }), "record_rewrite_failure"); },
    async ensureRequests(digestId) { return ok(await sb.rpc("ensure_requests", { p_digest_id: digestId }), "ensure_requests"); },
    async enqueueOutbox(p) { return ok(await sb.rpc("enqueue_outbox", { p }), "enqueue_outbox"); },
    async openDigests() { return q("select d.digest_id, d.root_ts from public.slack_digests d join public.newsletter_editions e on e.id=d.edition_id where d.ingest_status='drafted' and e.status in ('draft','draft_generated','content_ready','awaiting_admin_approval','changes_requested','approved')"); },
    async applyDecision(a) { return ok(await sb.rpc("apply_slack_decision", { p_channel: a.channel, p_thread_ts: a.threadTs, p_message_ts: a.messageTs, p_user: a.user, p_decision: a.decision, p_comment: a.comment, p_message_at: a.messageAt }), "apply_slack_decision"); },
  };
}

/** Outbox store over PGlite (as service_role), calling the same RPCs a real store would. */
export function pgliteOutboxStore(db, { now } = {}) {
  const sb = pgliteSupabase(db, { role: "service_role" });
  const ok = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data; };
  const q = async (sql) => { await db.exec("set role service_role"); try { return (await db.query(sql)).rows; } finally { await db.exec("reset role"); } };
  return {
    async peekQueued() { return q("select id, kind, digest_id, channel_id, thread_ts, body, attempts from public.slack_outbox where status='queued' order by created_at"); },
    async claim(limit) { return ok(await sb.rpc("claim_outbox", { p_limit: limit, ...(now ? { p_now: now() } : {}) }), "claim_outbox"); },
    async markSent(id, ts) { ok(await sb.rpc("mark_outbox_sent", { p_id: id, p_slack_ts: ts }), "mark_outbox_sent"); },
    async markFailed(id, code, retry, retryAfterSeconds = 60) { ok(await sb.rpc("mark_outbox_failed", { p_id: id, p_code: code, p_retry: retry, p_retry_after_seconds: retryAfterSeconds, ...(now ? { p_now: now() } : {}) }), "mark_outbox_failed"); },
  };
}

/** Clarification + regeneration stores over PGlite (as service_role), calling the same RPCs a real store would. */
export function pgliteClarifyStore(db, { now } = {}) {
  const sb = pgliteSupabase(db, { role: "service_role" });
  const ok = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data; };
  const q = async (sql) => { await db.exec("set role service_role"); try { return (await db.query(sql)).rows; } finally { await db.exec("reset role"); } };
  return {
    async openThreads() {
      return q("select d.digest_id, d.channel_id, d.root_ts, min(o.slack_ts) as outbox_ts from public.slack_digests d join public.slack_outbox o on o.digest_id = d.digest_id and o.status = 'sent' join public.newsletter_editions e on e.id = d.edition_id where e.status not in ('published','archived') group by d.digest_id, d.channel_id, d.root_ts");
    },
    async applyClarification(a) { return ok(await sb.rpc("apply_clarification", { p: { ...a, ...(now ? { now: now().toISOString() } : {}) } }), "apply_clarification"); },
    async listWork(limit) { return ok(await sb.rpc("list_regeneration_work", { p_limit: limit }), "list_regeneration_work"); },
    async createProposal(p) { return ok(await sb.rpc("create_revision_proposal", { p }), "create_revision_proposal"); },
    async recordFailure(storyId, responseIds, code) { return ok(await sb.rpc("record_revision_failure", { p_story: storyId, p_response_ids: responseIds, p_code: code }), "record_revision_failure"); },
  };
}
