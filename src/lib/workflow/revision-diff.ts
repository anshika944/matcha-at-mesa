/** Pure helpers for the revision review screen. No I/O, no framework imports: unit-tested with plain node. */

export const REVISION_FIELDS = ["headline", "short_description", "full_content", "external_url"] as const;
export type RevisionField = (typeof REVISION_FIELDS)[number];
export const FIELD_TITLE: Record<RevisionField, string> = { headline: "Headline", short_description: "Summary", full_content: "Body", external_url: "Link" };
/** Where each field lives in the first AI draft (story.ai_original). The link was never recorded there. */
const ORIGINAL_KEY: Record<RevisionField, string | null> = { headline: "headline", short_description: "summary", full_content: "body", external_url: null };

export type DiffPart = { kind: "same" | "del" | "add"; text: string };
const MAX_WORDS = 1500;

/** Word-level diff (longest common subsequence). Falls back to whole-text replace when a text is very long. */
export function wordDiff(a: string | null | undefined, b: string | null | undefined): DiffPart[] {
  const x = (a ?? "").split(/(\s+)/).filter((t) => t !== ""), y = (b ?? "").split(/(\s+)/).filter((t) => t !== "");
  if (!x.length && !y.length) return [];
  if (x.length > MAX_WORDS * 2 || y.length > MAX_WORDS * 2) return ([{ kind: "del", text: a ?? "" }, { kind: "add", text: b ?? "" }] as DiffPart[]).filter((p) => p.text);
  const n = x.length, m = y.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: DiffPart[] = [];
  const push = (kind: DiffPart["kind"], text: string) => { const last = out[out.length - 1]; if (last && last.kind === kind) last.text += text; else out.push({ kind, text }); };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { push("same", x[i]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) push("del", x[i++]);
    else push("add", y[j++]);
  }
  while (i < n) push("del", x[i++]);
  while (j < m) push("add", y[j++]);
  return out;
}

export type StoryText = { headline: string | null; short_description: string | null; full_content: string | null; external_url: string | null; ai_original?: unknown; content_origin?: string };
export type ProposalText = { proposed_headline: string | null; proposed_short_description: string | null; proposed_full_content: string | null; proposed_external_url: string | null };
export type FieldView = {
  field: RevisionField; title: string; original: string | null; current: string | null; proposed: string | null;
  changed: boolean;                 // proposal differs from what is live now
  adminEdited: boolean;             // live text differs from the first AI draft
  diff: DiffPart[];                 // current -> proposed
};

const norm = (s: string | null | undefined) => (s ?? "").trim();
export function originalOf(story: StoryText, field: RevisionField): string | null {
  const key = ORIGINAL_KEY[field];
  const ai = story.ai_original;
  if (!key || !ai || typeof ai !== "object") return null;
  const v = (ai as Record<string, unknown>)[key];
  return typeof v === "string" ? v : null;
}

export function fieldViews(story: StoryText, rev: ProposalText): FieldView[] {
  return REVISION_FIELDS.map((field) => {
    const current = story[field] ?? null;
    const proposed = rev[`proposed_${field}` as keyof ProposalText] as string | null;
    const original = originalOf(story, field);
    return {
      field, title: FIELD_TITLE[field], original, current, proposed,
      changed: norm(current) !== norm(proposed),
      adminEdited: original !== null && norm(original) !== norm(current),
      diff: wordDiff(current, proposed),
    };
  });
}

export type MissingItem = { field: string; why?: string };
/** "What changed and why", in words the admin can check: answers used, gaps closed, gaps left. */
export function explainRevision(args: {
  currentMissing: MissingItem[]; proposedMissing: MissingItem[]; answers: { field: string; value: string }[]; warnings: unknown;
}): { closed: string[]; stillMissing: string[]; newlyMissing: string[]; answersUsed: { field: string; value: string }[]; warnings: string[] } {
  const cur = new Set(args.currentMissing.map((m) => m.field)), prop = new Set(args.proposedMissing.map((m) => m.field));
  return {
    closed: [...cur].filter((f) => !prop.has(f)).sort(),
    stillMissing: [...prop].filter((f) => cur.has(f)).sort(),
    newlyMissing: [...prop].filter((f) => !cur.has(f)).sort(),
    answersUsed: args.answers,
    warnings: Array.isArray(args.warnings) ? args.warnings.filter((w): w is string => typeof w === "string").slice(0, 20) : [],
  };
}

/** Editions with year >= 2090 are SAMPLE data (staging/local only; the database refuses them in production and refuses to publish them). */
export const isSampleYear = (year: number | null | undefined) => (year ?? 0) >= 2090;

export const REVISION_STATUS_LABEL: Record<string, string> = { proposed: "Awaiting review", accepted: "Accepted", discarded: "Discarded", superseded: "Superseded", failed: "Failed" };
