import test from "node:test"; import assert from "node:assert/strict";
import { checkNewPassword, isLinkType } from "../password-policy.ts";
test("password policy", () => {
  assert.match(checkNewPassword("short", "short"), /12/);
  assert.match(checkNewPassword("a-long-enough-pass", "a-long-enough-different"), /match/);
  assert.match(checkNewPassword("aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa"), /repetitive/);
  assert.match(checkNewPassword("x".repeat(129), "x".repeat(129)), /at most/);
  assert.equal(checkNewPassword(undefined, undefined), "Enter a password.");
  assert.equal(checkNewPassword("correct horse battery", "correct horse battery"), null);
});
test("only recovery and invite links are accepted", () => {
  assert.equal(isLinkType("recovery"), true); assert.equal(isLinkType("invite"), true);
  for (const t of ["signup", "magiclink", "email_change", "", null, undefined]) assert.equal(isLinkType(t), false);
});
