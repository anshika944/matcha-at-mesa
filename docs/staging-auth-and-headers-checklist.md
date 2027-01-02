# Staging Checklist For Authentication And Security Headers (M5, M7, L6, L7)

Nothing in this list has been done. It lists what the local tests cannot prove and what to check on the staging project once it exists and is approved.

## Authentication Settings (M7)

| Setting (Supabase dashboard, staging project) | Wanted value | Why it cannot be tested locally |
|---|---|---|
| Sign-ups | Disabled (invite only) | Local backend has no sign-up endpoint |
| Allowed email domain | Only `@mesaschool.co` admins exist in Auth users | The app also refuses other domains, but Auth is the first lock |
| Auth rate limits (emails sent, token verification) | Defaults or stricter; note the values in the staging report | The app throttle is per server instance, so Auth limits are the real control |
| "Magic Link" email template | Link points to `{{ .SiteURL }}/admin/auth/callback?token_hash={{ .TokenHash }}&type=email` | Supabase's default link works only in the browser that asked for it, and a mail scanner can use it up |
| Email sending (SMTP) | The school's own mail service | Supabase's built-in sender delivers only to members of the Supabase team, a few emails an hour |
| Site URL and redirect allow list | The site's own address, and `/admin/auth/callback` on it. No wildcards | Not testable locally |
| JWT expiry and refresh token reuse detection | Defaults or stricter | Not testable locally |
| Session cookies | `Secure`, `HttpOnly` where Supabase sets them, `SameSite=Lax`; check in browser dev tools on the staging site | Local site runs on http |

## Headers (M5)

| Check | How |
|---|---|
| CSP, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, HSTS on every route | Load the staging site and an admin page, read the response headers |
| Admin pages, login, public newsletter, image gallery all work under the CSP | Click through once; look for CSP violations in the browser console |
| Images load from the staging storage host only | `NEXT_PUBLIC_SUPABASE_URL` must be set at build time (L6); a build without it allows no remote images |
| HSTS | Sent only in production builds. Raise the max-age or add preload only after staging has run clean |

## Known Limits

| Item | State |
|---|---|
| CSP allows inline scripts and styles | Deliberate. A nonce policy would make every page dynamic, including the public newsletter. Revisit after staging |
| App login throttle is in memory | Per server instance. It slows guessing but does not replace Auth rate limits |
| Domain check at sign-in | A second lock behind the `admin_users` table. It can only narrow access |
