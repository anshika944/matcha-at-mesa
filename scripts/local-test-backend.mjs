// TEST-ONLY. An isolated stand-in for Supabase (login + REST + RPC over HTTP) backed by PGlite, so the real Next.js
// dashboard can be driven in a real browser WITHOUT touching production. It is NOT Supabase: no Docker / Supabase CLI exists here.
// It runs the project's real migrations 1, 2, 3a, 3b inside an in-memory Postgres, enforces RLS via real Postgres roles, and
// speaks the subset of the GoTrue / PostgREST protocol that supabase-js uses. It never reads .env.local and never opens a
// connection to any real service.
//   node scripts/local-test-backend.mjs            (listens on 127.0.0.1:54399)
import http from "node:http";
import crypto from "node:crypto";
import { freshDb } from "../src/lib/db-testing/harness.mjs";

const PORT = Number(process.env.LOCAL_BACKEND_PORT ?? 54399);
const SECRET = crypto.randomBytes(32).toString("hex");
export const ANON_KEY = "local-test-anon-key";

const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
const sign = (payload) => { const h = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}`; return `${h}.${crypto.createHmac("sha256", SECRET).update(h).digest("base64url")}`; };
function verify(t) {
  const [h, p, s] = (t ?? "").split(".");
  if (!s || crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url") !== s) return null;
  const pl = JSON.parse(Buffer.from(p, "base64url").toString());
  return pl.exp * 1000 > Date.now() ? pl : null;
}

const db = await freshDb((process.env.LOCAL_BACKEND_MIGRATIONS ?? "m1,m2,p3a,p3b").split(","));
const users = new Map();       // email -> { id }
const links = new Map();       // email -> the newest unused sign-in token (stands in for the mailbox)
const refresh = new Map();     // refresh token -> user id
let queue = Promise.resolve();
const serial = (fn) => { const r = queue.then(fn, fn); queue = r.catch(() => {}); return r; };

const q = (s) => `"${s.replace(/"/g, '""')}"`;
const ident = (s) => { if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw Object.assign(new Error(`bad identifier ${s}`), { status: 400 }); return q(s); };
const unsupported = (m) => Object.assign(new Error(`local backend: unsupported ${m}`), { status: 501 });

function filterSql(key, val, params) {
  const parts = val.split(".");
  const neg = parts[0] === "not";
  if (neg) parts.shift();
  const op = parts.shift();
  const v = parts.join(".");
  const col = ident(key);
  const p = (x) => { params.push(x); return `$${params.length}`; };
  let s;
  switch (op) {
    case "eq": s = `${col} = ${p(v)}`; break;
    case "neq": s = `${col} <> ${p(v)}`; break;
    case "gt": s = `${col} > ${p(v)}`; break;
    case "gte": s = `${col} >= ${p(v)}`; break;
    case "lt": s = `${col} < ${p(v)}`; break;
    case "lte": s = `${col} <= ${p(v)}`; break;
    case "like": s = `${col} like ${p(v.replace(/\*/g, "%"))}`; break;
    case "ilike": s = `${col} ilike ${p(v.replace(/\*/g, "%"))}`; break;
    case "is": s = v === "null" ? `${col} is null` : v === "true" ? `${col} is true` : `${col} is false`; break;
    case "in": s = `${col} in (${splitList(v.replace(/^\(|\)$/g, "")).map(p).join(",") || "null"})`; break;
    default: throw unsupported(`filter operator ${op}`);
  }
  return neg ? `not (${s})` : s;
}
const splitList = (x) => x === "" ? [] : x.split(",").map((t) => t.replace(/^"|"$/g, ""));
function orSql(expr, params) {
  const inner = expr.replace(/^\(|\)$/g, "");
  return "(" + inner.split(",").map((part) => { const [k, ...r] = part.split("."); return filterSql(k, r.join("."), params); }).join(" or ") + ")";
}
function whereOf(url, params) {
  const parts = [];
  for (const [k, v] of url.searchParams) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)) continue;
    parts.push(k === "or" ? orSql(v, params) : filterSql(k, v, params));
  }
  return parts.length ? ` where ${parts.join(" and ")}` : "";
}
function orderOf(url) {
  const o = url.searchParams.get("order");
  if (!o) return "";
  return " order by " + o.split(",").map((t) => { const [c, ...f] = t.split("."); return `${ident(c)} ${f.includes("desc") ? "desc" : "asc"}${f.includes("nullsfirst") ? " nulls first" : f.includes("nullslast") ? " nulls last" : ""}`; }).join(", ");
}
function selectList(url) {
  const sel = url.searchParams.get("select") ?? "*";
  if (/[()]/.test(sel)) throw unsupported("embedded select");
  return sel === "*" ? "*" : sel.split(",").map((c) => ident(c.trim())).join(", ");
}

async function run(req, url, body, claims) {
  const role = claims ? "authenticated" : "anon";
  const sub = claims?.sub ?? "";
  const m = req.method;
  const accept = req.headers.accept ?? "";
  const single = accept.includes("vnd.pgrst.object");
  const prefer = req.headers.prefer ?? "";
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [sub]);
    const path = url.pathname.replace("/rest/v1/", "");
    let rows;
    if (path.startsWith("rpc/")) {
      const fn = ident(path.slice(4));
      const args = body && typeof body === "object" ? Object.entries(body) : [];
      // text[] parameters need a Postgres array literal; jsonb parameters stay JSON. Look the declared type up instead of guessing.
      const types = (await tx.query("select p.proargnames n, p.proargtypes::oid[]::int[] t from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname=$1 limit 1", [path.slice(4)])).rows[0];
      const isArr = (k) => { const i = types?.n?.indexOf(k) ?? -1; return i >= 0 && [1009, 1015, 2951].includes(types.t[i]); };
      const lit = (a) => "{" + a.map((x) => '"' + String(x).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"').join(",") + "}";
      const params = args.map(([k, v]) => (Array.isArray(v) && isArr(k) ? lit(v) : v !== null && typeof v === "object" ? JSON.stringify(v) : v));
      const named = args.map(([k], i) => `${ident(k)} := $${i + 1}`).join(", ");
      const r = await tx.query(`select to_json(public.${fn}(${named})) as r`, params).catch(async (e) => {
        if (/void|to_json/.test(String(e.message))) { return tx.query(`select public.${fn}(${named})`, params).then(() => ({ rows: [{ r: null }] })); }
        throw e;
      });
      return { status: 200, body: r.rows[0]?.r ?? null };
    }
    const table = `public.${ident(path)}`;
    const params = [];
    if (m === "GET" || m === "HEAD") {
      const lim = url.searchParams.get("limit"), off = url.searchParams.get("offset");
      const sql = `select coalesce(json_agg(t), '[]'::json) as j from (select ${selectList(url)} from ${table}${whereOf(url, params)}${orderOf(url)}${lim ? ` limit ${Number(lim)}` : ""}${off ? ` offset ${Number(off)}` : ""}) t`;
      rows = (await tx.query(sql, params)).rows[0].j;
      const headers = {};
      if (prefer.includes("count=exact")) {
        const cp = []; const c = (await tx.query(`select count(*)::int as n from ${table}${whereOf(url, cp)}`, cp)).rows[0].n;
        headers["Content-Range"] = `0-${Math.max(rows.length - 1, 0)}/${c}`;
      }
      return finish(rows, single, headers);
    }
    const ret = prefer.includes("return=representation");
    const sel = url.searchParams.get("select") ? selectList(url) : "*";
    if (m === "POST") {
      const list = Array.isArray(body) ? body : [body];
      const cols = [...new Set(list.flatMap((o) => Object.keys(o)))];
      const colSql = cols.map(ident).join(", ");
      const conflict = url.searchParams.get("on_conflict");
      const tail = prefer.includes("resolution=merge-duplicates") && conflict
        ? ` on conflict (${conflict.split(",").map(ident).join(",")}) do update set ${cols.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(", ")}` : "";
      const sql = `with ins as (insert into ${table} (${colSql}) select ${colSql} from jsonb_populate_recordset(null::${table}, $1::jsonb)${tail} returning ${sel}) select coalesce(json_agg(ins), '[]'::json) as j from ins`;
      rows = (await tx.query(sql, [JSON.stringify(list)])).rows[0].j;
      return { status: 201, body: ret ? (single ? rows[0] : rows) : null };
    }
    if (m === "PATCH") {
      const cols = Object.keys(body);
      const sets = `(${cols.map(ident).join(", ")}) = (select ${cols.map(ident).join(", ")} from jsonb_populate_record(null::${table}, $1::jsonb))`;
      params.push(JSON.stringify(body));
      const w = whereOf(url, params);
      const sql = `with up as (update ${table} set ${sets}${w} returning ${sel}) select coalesce(json_agg(up), '[]'::json) as j from up`;
      rows = (await tx.query(sql, params)).rows[0].j;
      return { status: ret ? 200 : 204, body: ret ? (single ? rows[0] ?? null : rows) : null };
    }
    if (m === "DELETE") {
      const sql = `with d as (delete from ${table}${whereOf(url, params)} returning ${sel}) select coalesce(json_agg(d), '[]'::json) as j from d`;
      rows = (await tx.query(sql, params)).rows[0].j;
      return { status: ret ? 200 : 204, body: ret ? rows : null };
    }
    throw unsupported(`method ${m}`);
  });
}
function finish(rows, single, headers) {
  if (!single) return { status: 200, body: rows, headers };
  if (rows.length !== 1) return { status: 406, body: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${rows.length} rows`, hint: null } };
  return { status: 200, body: rows[0], headers };
}

const userJson = (u, email) => ({ id: u, aud: "authenticated", role: "authenticated", email, email_confirmed_at: new Date().toISOString(), app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() });
const session = (id, email) => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const rt = crypto.randomBytes(16).toString("hex"); refresh.set(rt, { id, email });
  return { access_token: sign({ sub: id, role: "authenticated", aud: "authenticated", email, exp, iat: exp - 3600 }), token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: rt, user: userJson(id, email) };
};

const readBody = (req) => new Promise((res) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => { const t = Buffer.concat(c).toString(); try { res(t ? JSON.parse(t) : null); } catch { res(null); } }); });
const send = (res, status, body, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(body === null || body === undefined ? "" : JSON.stringify(body)); };

const chaos = { fail: false, delayMs: 0 };      // test controls for the browser run: force database errors / slow responses
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  try {
    if (url.pathname === "/__admin/chaos") { chaos.fail = url.searchParams.get("fail") === "1"; chaos.delayMs = Number(url.searchParams.get("delay") ?? 0); return send(res, 200, chaos); }
    if (url.pathname.startsWith("/rest/v1/")) { if (chaos.delayMs) await new Promise((r) => setTimeout(r, chaos.delayMs)); if (chaos.fail) return send(res, 500, { code: "XX000", message: "forced failure (browser test)" }); }
    if (url.pathname === "/__health") return send(res, 200, { ok: true });
    if (url.pathname === "/__admin/sql" && req.method === "POST") {     // test control only: seed / inspect from the test script
      const { sql, params } = await readBody(req);
      return send(res, 200, await serial(async () => (await db.query(sql, params ?? [])).rows));
    }
    if (url.pathname === "/__admin/user" && req.method === "POST") {
      const { email, name, role, slack } = await readBody(req);
      return send(res, 200, await serial(async () => {
        const u = (await db.query("insert into auth.users (email) values ($1) returning id", [email])).rows[0].id;
        users.set(email, { id: u });
        if (role === null) return { userId: u };
        const a = (await db.query("insert into public.admin_users (auth_user_id,name,email,role,slack_user_id) values ($1,$2,$3,$4,$5) returning id", [u, name, email, role, slack ?? null])).rows[0];
        return { userId: u, adminId: a.id };
      }));
    }
    if (url.pathname === "/__admin/link") return send(res, 200, { token: links.get(url.searchParams.get("email")) ?? null });   // "read the mailbox"
    if (url.pathname === "/auth/v1/otp" && req.method === "POST") {         // asks for a sign-in link; never creates an account
      const b = await readBody(req), email = (b?.email ?? "").toLowerCase();
      if (!users.has(email)) return send(res, 422, { code: 422, error_code: "otp_disabled", msg: "Signups not allowed for otp" });
      links.set(email, "pkce_" + crypto.randomBytes(28).toString("hex"));
      return send(res, 200, {});
    }
    if (url.pathname === "/auth/v1/verify" && req.method === "POST") {      // one use only
      const b = await readBody(req), hit = [...links].find(([, t]) => t === b?.token_hash);
      if (!hit || !["email", "magiclink"].includes(b.type)) return send(res, 403, { code: 403, error_code: "otp_expired", msg: "Email link is invalid or has expired" });
      links.delete(hit[0]); return send(res, 200, session(users.get(hit[0]).id, hit[0]));
    }
    if (url.pathname === "/auth/v1/token" && req.method === "POST") {
      const b = await readBody(req); const grant = url.searchParams.get("grant_type");
      if (grant === "refresh_token") {
        const r = refresh.get(b?.refresh_token); if (!r) return send(res, 400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
        refresh.delete(b.refresh_token); return send(res, 200, session(r.id, r.email));
      }
      return send(res, 400, { msg: "unsupported grant" });
    }
    if (url.pathname === "/auth/v1/user") {
      const c = verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!c) return send(res, 401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
      return send(res, 200, userJson(c.sub, c.email));
    }
    if (url.pathname === "/auth/v1/logout") return send(res, 204, null);
    if (url.pathname.startsWith("/rest/v1/")) {
      const claims = verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      const body = req.method === "GET" || req.method === "HEAD" ? null : await readBody(req);
      const out = await serial(() => run(req, url, body, claims));
      return send(res, out.status, out.body, out.headers);
    }
    return send(res, 404, { message: "not found" });
  } catch (e) {
    const status = e.status ?? (e.code === "42501" ? 403 : 400);
    if (status === 501) console.error("[local-backend] UNSUPPORTED:", e.message);
    return send(res, status, { code: e.code ?? "P0001", message: String(e.message), details: null, hint: null });
  }
});
server.listen(PORT, "127.0.0.1", () => console.log(`local test backend (PGlite, NOT Supabase) on http://127.0.0.1:${PORT}`));
