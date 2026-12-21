// Creates an admin/editor: Supabase Auth user + admin_users row, then emails them a set-password link.
// No password is ever chosen, printed or shared: the account gets an unrecoverable random password, and the person sets their own
// through the emailed link (/admin/auth/callback -> /admin/set-password).
//
//   node scripts/create-admin.mjs --email a@b.com --name "Full Name" --role admin|editor --slack U123ABC [--dry-run]
//   node scripts/create-admin.mjs --email a@b.com --resend            (re-send the link to an existing admin)
//
// PRODUCTION: run only after the owner has approved account creation and disabled public signup (the script refuses otherwise).
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { env } from "./_env.mjs";
import { checkAdminInviteEmail } from "../src/lib/admin/email-policy.ts";

const arg = (k) => { const i = process.argv.indexOf("--" + k); return i > -1 ? process.argv[i + 1] : undefined; };
const flag = (k) => process.argv.includes("--" + k);
const email = arg("email")?.toLowerCase(), name = arg("name"), role = arg("role") ?? "editor", slack = arg("slack");
const resend = flag("resend"), dry = flag("dry-run");
if (!email || (!resend && (!name || !["admin", "editor"].includes(role)))) {
  console.error('usage: --email <e> --name "<n>" --role admin|editor [--slack <id>] [--dry-run]   |   --email <e> --resend'); process.exit(1);
}
if (slack && !/^U[A-Z0-9]{8,}$/.test(slack)) { console.error("--slack must look like a Slack member ID (U…)."); process.exit(1); }

// Eligibility only (the domain list lives in src/lib/admin/email-policy.ts). It does not grant access: the person still needs this script's
// Auth user + admin_users row. Checked before anything else, including --dry-run and --resend.
const eligible = checkAdminInviteEmail(email);
if (!eligible.ok) { console.error("REFUSING: " + eligible.reason); process.exit(1); }
if (eligible.email !== email) { console.error("REFUSING: remove stray spaces from the email argument."); process.exit(1); }

const url = env("NEXT_PUBLIC_SUPABASE_URL");
const local = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);

// Refuse while anyone on the internet can still create an auth account.
const settings = await (await fetch(url + "/auth/v1/settings", { headers: { apikey: env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") } })).json();
if (settings.disable_signup !== true && !local) { console.error("REFUSING: public signup is still enabled on this Supabase project. Disable it first (Authentication > Sign In / Providers)."); process.exit(1); }

if (dry) { console.log(`DRY RUN: would ${resend ? "re-send an invitation to" : `create ${role} "${name}" (slack ${slack ?? "none"}) and invite`} ${email} on ${local ? "a LOCAL" : "the real"} project. Nothing changed.`); process.exit(0); }

const admin = createClient(url, env("SUPABASE_SECRET_KEY"), { auth: { persistSession: false } });
const publicClient = createClient(url, env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), { auth: { persistSession: false } });

if (!resend) {
  const { data, error } = await admin.auth.admin.createUser({ email, password: randomBytes(32).toString("base64url"), email_confirm: true, user_metadata: { name } });
  if (error) { console.error("createUser failed:", error.message); process.exit(1); }
  const { error: aErr } = await admin.from("admin_users").insert({ auth_user_id: data.user.id, name, email, role, slack_user_id: slack ?? null });
  if (aErr) { await admin.auth.admin.deleteUser(data.user.id); console.error("admin_users insert failed (auth user rolled back):", aErr.message); process.exit(1); }
  console.log(`Created ${role}: ${email}`);
} else {
  const { data } = await admin.from("admin_users").select("id").eq("email", email).maybeSingle();
  if (!data) { console.error("No admin_users row for that email; refusing to send an invitation."); process.exit(1); }
}
const { error: mErr } = await publicClient.auth.resetPasswordForEmail(email);
if (mErr) { console.error("Account is ready, but the invitation email failed:", mErr.message, "\nRe-run with --resend once email delivery is fixed."); process.exit(1); }
console.log("Invitation email requested. The person sets their own password from the link; nothing secret was printed.");
