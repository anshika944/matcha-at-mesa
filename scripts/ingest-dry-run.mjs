// READ-ONLY dry-run ingestion of #newsletter-pg. Writes nothing to Slack or Supabase. Prints the report (no message text, no token).
// Usage: npm run ingest:dry-run   (also writes a local JSON report to ./ingest-report.json, which is git-ignored)
import fs from "node:fs";
import "./_env.mjs";
import { createSlackReader } from "../src/lib/slack/client.ts";
import { ingestDigests } from "../src/lib/slack/ingest/ingest.ts";
import { parseDigestThread, sourceKey } from "../src/lib/slack/digest/parse-digest.ts";

const reader = createSlackReader({ token: process.env.SLACK_READER_TOKEN ?? "" });
const { report } = await ingestDigests({ reader, parser: { parseDigestThread, sourceKey } });
console.log(JSON.stringify(report, null, 2));
fs.writeFileSync(new URL("../ingest-report.json", import.meta.url), JSON.stringify(report, null, 2));
