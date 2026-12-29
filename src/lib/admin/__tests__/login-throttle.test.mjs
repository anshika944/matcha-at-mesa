import test from "node:test";
import assert from "node:assert/strict";
import { createLoginThrottle, clientKey } from "../login-throttle.ts";

const clock = () => { let t = 1_000_000; return { now: () => t, tick: (ms) => { t += ms; } }; };

test("M7: five failures for one email lock it, with a retry time, and other emails stay open", () => {
  const c = clock(), th = createLoginThrottle({ now: c.now });
  for (let i = 0; i < 5; i++) { assert.equal(th.check("a@mesaschool.co", "1.1.1.1").allowed, true); th.failure("a@mesaschool.co", "1.1.1.1"); }
  const r = th.check("A@MesaSchool.co ", "1.1.1.1");
  assert.equal(r.allowed, false);
  assert.ok(r.retryAfterSeconds > 800 && r.retryAfterSeconds <= 900);
  assert.equal(th.check("b@mesaschool.co", "2.2.2.2").allowed, true);
});

test("M7: the lock ends when the window passes", () => {
  const c = clock(), th = createLoginThrottle({ now: c.now });
  for (let i = 0; i < 5; i++) th.failure("a@x.co", "1.1.1.1");
  assert.equal(th.check("a@x.co", "9.9.9.9").allowed, false);
  c.tick(15 * 60_000 + 1);
  assert.equal(th.check("a@x.co", "9.9.9.9").allowed, true);
});

test("M7: a success clears that email, and many different emails from one address lock the address", () => {
  const c = clock(), th = createLoginThrottle({ now: c.now });
  for (let i = 0; i < 4; i++) th.failure("a@x.co", "1.1.1.1");
  th.success("a@x.co");
  for (let i = 0; i < 4; i++) th.failure("a@x.co", "1.1.1.1");
  assert.equal(th.check("a@x.co", "1.1.1.1").allowed, true, "count restarted after a success");
  const th2 = createLoginThrottle({ now: c.now });
  for (let i = 0; i < 20; i++) th2.failure(`user${i}@x.co`, "6.6.6.6");
  assert.equal(th2.check("fresh@x.co", "6.6.6.6").allowed, false, "the address is locked even for a new email");
  assert.equal(th2.check("fresh@x.co", "7.7.7.7").allowed, true);
});

test("M7: memory is bounded and the client key comes from proxy headers", () => {
  const th = createLoginThrottle({ maxKeys: 10 });
  for (let i = 0; i < 100; i++) th.failure(`u${i}@x.co`, `ip${i}`);
  assert.ok(th.size().emails <= 10 && th.size().clients <= 10);
  assert.equal(clientKey(new Headers({ "x-forwarded-for": "3.3.3.3, 10.0.0.1" })), "3.3.3.3");
  assert.equal(clientKey(new Headers()), "unknown");
});
