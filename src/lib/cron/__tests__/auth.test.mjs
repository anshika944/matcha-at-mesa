import test from "node:test"; import assert from "node:assert/strict";
import { cronAuthorised } from "../auth.ts";
const S = "x".repeat(32);
test("cron auth fails closed", () => {
  assert.equal(cronAuthorised("Bearer " + S, undefined), false);
  assert.equal(cronAuthorised("Bearer short", "short"), false);
  assert.equal(cronAuthorised(null, S), false);
  assert.equal(cronAuthorised("Bearer wrong" + "y".repeat(20), S), false);
  assert.equal(cronAuthorised(S, S), false);
  assert.equal(cronAuthorised("Bearer " + S, S), true);
});
