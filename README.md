# Matcha at Mesa

Monthly newsletter platform for Mesa School of Business: a public interactive newsletter plus (Milestone 4) an admin dashboard.

## Run

```bash
npm install
cp .env.example .env.local   # Supabase values are only needed from Milestone 4
npm run dev                  # http://localhost:3000
npm run lint && npm run typecheck && npm run build
```

## Architecture

- `src/lib/validation/newsletter.ts` – Zod schema = the edition data model (types are inferred from it).
- `src/data/seed/` – seed editions (December 2026, transcribed from `reference/*.pptx`). Validated on import.
- `src/services/editions.ts` – the only data-access layer; swap seed → Supabase here without touching components.
- `src/components/newsletter/` – edition renderer. Contains no edition-specific content.
- Routes: `/` (current edition), `/newsletter/[edition]` (any edition, e.g. `/newsletter/december-2026`).

### Adding an edition today
Add a file in `src/data/seed/`, register it in `src/data/seed/index.ts`. No component changes. (Milestone 4 replaces this with the admin dashboard; Milestone 5 with an authenticated ingestion API.)

## Supabase

Migrations live in `supabase/migrations/` (applied in order via the Supabase SQL editor). `supabase/verify_catalog.sql` is a read-only structural check.

| Script | Purpose |
|---|---|
| `npm run setup` | Shows what is left to do before the monthly process can run, and turns it on or off (`--site`, `--go-live`, `--stop`). See `docs/slack-review-and-collection.md`. |
| `node scripts/import-december.ts` | Imports the December seed as a **draft** (idempotent; never overwrites). |
| `node scripts/create-admin.mjs --email … --name "…" --role admin\|editor --slack U… [--dry-run]` | Creates an admin (email must be @mesaschool.co) There is no password: the person signs in with a link sent to that address. This command sends no email. Refuses while public signup is enabled. **Needs owner approval before use on production.** |
| `node scripts/probe-supabase-readonly.mjs` | Read-only health probe of the real project (no secrets printed). |
| `node scripts/verify-december-readonly.mjs [fingerprint]` | Read-only fingerprint of the December seed edition; compare before/after any migration. |
| `npm run test:cron` | Isolated test of `/api/cron/ingest` against a local production build with dummy credentials (`NEXT_DIST_DIR=.next-local-test npx next build` first). |
| `npm test` / `npm run test:browser` | Mock + PGlite + e2e suites / Edge browser run against the local stand-in (not real Supabase). |
| `node scripts/verify-live.ts` | 90+ live checks. **WRITES temporary rows/users to the real project: do not run without approval.** |
| `node scripts/e2e-admin.mjs` | Browser test of admin sign-in, preview and sign-out (dev server must be running). |
| `node scripts/e2e-public-db.ts` | Public site rendering from the DB (run the dev server with `NEWSLETTER_DATA_SOURCE=supabase`). |

**Data source.** `NEWSLETTER_DATA_SOURCE` = `seed` (default; also the fallback when Supabase isn't configured) or `supabase`. Switch to `supabase` only after an admin has approved and published an edition; until then the public site would show the "first edition" empty state because December is a draft.

**Slack.** Monthly collection and approval buttons, both off by default: see `docs/slack-review-and-collection.md`.

**Admin.** `/admin` (sign in at `/admin/login`). Drafts are previewable at `/admin/preview/<slug>` for signed-in admins only.

## Notes
- Fonts: Manrope (Google Fonts). "New York Large" is not bundled; the stack uses the system "New York" on Apple devices and Newsreader elsewhere. Drop licensed font files in `public/assets/fonts` and add `next/font/local` to use them.
- "Download PDF" uses the edition's `pdfUrl` if set, otherwise the browser print dialog (Save as PDF). Server-side PDF generation is not built yet.
- Editions that are not `published` show a "Draft preview" badge and are `noindex`. Access control for drafts arrives with admin auth (Milestone 4).
