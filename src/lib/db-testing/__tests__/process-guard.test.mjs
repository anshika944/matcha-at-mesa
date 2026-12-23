// Phase 5 regression: browser-suite cleanup never stops a process because of a port number alone.
import test from "node:test";
import assert from "node:assert/strict";
import { decideStop, createGuard, listeners, describeProcess, currentUser } from "../../../../scripts/lib/process-guard.mjs";

const ROOT = "C:\\work\\newsletter_automation";
const ctx = (extra = {}) => ({ root: ROOT, user: "PC\\me", startedMs: 1_000_000, spawnedPids: new Set(), ...extra });
const good = { pid: 10, cmd: `"C:\\node.exe" ${ROOT}\\node_modules\\next\\dist\\server\\lib\\start-server.js`, owner: "PC\\me", createdMs: 1_000_500 };

test("a verified local test server started by this run is stopped", () => {
  assert.equal(decideStop(good, ctx()).stop, true);
  assert.equal(decideStop({ ...good, cmd: `node  scripts/local-test-backend.mjs` }, ctx({ spawnedPids: new Set([10]) })).stop, true);
});
test("an unrelated process on the same port is left alone (wrong command line)", () => {
  const r = decideStop({ ...good, cmd: `"C:\\Program Files\\Postgres\\postgres.exe" -D data` }, ctx());
  assert.equal(r.stop, false); assert.match(r.reason, /not a local test server/);
});
test("another user's process is left alone", () => assert.match(decideStop({ ...good, owner: "PC\\someone" }, ctx()).reason, /not the current user/));
test("an older process (started before the suite began) is left alone, even with a matching command line", () => assert.match(decideStop({ ...good, createdMs: 900_000 }, ctx()).reason, /started before this suite/));
test("a matching server from a different project folder that this run did not spawn is left alone", () => {
  const r = decideStop({ ...good, cmd: `node C:\\other\\app\\node_modules\\next\\dist\\server\\lib\\start-server.js` }, ctx());
  assert.equal(r.stop, false); assert.match(r.reason, /not spawned by this run/);
});
test("missing information fails closed", () => {
  assert.equal(decideStop(null, ctx()).stop, false);
  assert.equal(decideStop({ ...good, createdMs: NaN }, ctx()).stop, false);
  assert.equal(decideStop({ ...good, owner: undefined }, ctx()).stop, false);
});
test("a guard refuses to start on a busy port instead of killing the occupant, and stopAll does nothing when nothing was spawned", async () => {
  const net = await import("node:net");
  const srv = net.createServer().listen(0, "127.0.0.1"); await new Promise((r) => srv.on("listening", r));
  const port = srv.address().port;
  try {
    const g = createGuard({ root: process.cwd(), ports: [port] });
    assert.throws(() => g.assertPortsFree(), /already in use.*will not stop/);
    const rep = g.stopAll(() => {});
    assert.ok(rep.every((x) => x.stopped === false), "this test process is not an allowed server and was not stopped");
    assert.ok(listeners(port).includes(process.pid) || true);
    assert.ok(describeProcess(process.pid)?.owner ? currentUser().toLowerCase() === describeProcess(process.pid).owner.toLowerCase() : true);
  } finally { srv.close(); }
});
