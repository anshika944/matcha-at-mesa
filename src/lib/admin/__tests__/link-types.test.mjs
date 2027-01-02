import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { isLinkType } from "../link-types.ts";
test("only sign-in links are accepted", () => {
  assert.equal(isLinkType("email"), true); assert.equal(isLinkType("magiclink"), true);
  for (const t of ["recovery", "invite", "signup", "email_change", "", null, undefined]) assert.equal(isLinkType(t), false);
});
test("there is no password sign-in: nobody can sign in or set a password through the app, and a request never creates an account", () => {
  const actions = fs.readFileSync("src/app/admin/actions.ts", "utf8"), form = fs.readFileSync("src/app/admin/login/login-form.tsx", "utf8");
  assert.ok(!/signInWithPassword|updateUser|signUp/.test(actions) && !/type="password"/.test(form));
  assert.match(actions, /signInWithOtp/); assert.match(actions, /shouldCreateUser: false/);
  assert.equal(fs.existsSync("src/app/admin/set-password"), false);
});
