// Tiny .env.local loader for scripts (values are never printed).
import fs from "node:fs";
for (const line of fs.readFileSync(new URL("../.env.local", import.meta.url), "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
export const env = (k) => { if (!process.env[k]) throw new Error(`${k} is not set in .env.local`); return process.env[k]; };
