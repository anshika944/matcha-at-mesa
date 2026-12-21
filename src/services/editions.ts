import { cache } from "react";
import { seedEditions } from "@/data/seed";
import { editionOrder } from "@/lib/newsletter/format";
import {
  EDITION_COLUMNS, SECTION_COLUMNS, STORY_COLUMNS, rowsToEdition,
  type EditionRow, type SectionRow, type StoryRow,
} from "@/lib/newsletter/db-mapper";
import { editionSchema } from "@/lib/validation/newsletter";
import { isSupabaseConfigured, mediaUrl } from "@/lib/supabase/env";
import { createSupabasePublicClient } from "@/lib/supabase/server";
import type { Edition } from "@/types/newsletter";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Edition repository — the ONLY place the UI reads editions from.
 *
 * Source is chosen by NEWSLETTER_DATA_SOURCE:
 *   "seed"      (default) → src/data/seed, exactly as before. Also the fallback if Supabase isn't configured.
 *   "supabase"            → published editions from the database (anon key + RLS, so drafts can never leak).
 * Flip to "supabase" once an admin has approved and published an edition.
 */
const useDatabase = () => process.env.NEWSLETTER_DATA_SOURCE === "supabase" && isSupabaseConfigured();

/** Load editions (with sections + stories) through any client; RLS decides what is visible. */
export async function loadEditionsFrom(client: SupabaseClient, opts: { slug?: string } = {}): Promise<Edition[]> {
  let q = client.from("newsletter_editions").select(EDITION_COLUMNS);
  if (opts.slug) q = q.eq("slug", opts.slug);
  const { data: eds, error } = await q;
  if (error) throw new Error(`editions query failed: ${error.message}`);
  if (!eds?.length) return [];
  const ids = (eds as unknown as EditionRow[]).map((e) => e.id);

  const [secs, stories] = await Promise.all([
    client.from("newsletter_sections").select(SECTION_COLUMNS).in("edition_id", ids),
    client.from("newsletter_stories").select(STORY_COLUMNS).in("edition_id", ids).is("deleted_at", null).order("display_order"),
  ]);
  if (secs.error) throw new Error(`sections query failed: ${secs.error.message}`);
  if (stories.error) throw new Error(`stories query failed: ${stories.error.message}`);

  return (eds as unknown as EditionRow[]).map((e) =>
    editionSchema.parse(
      rowsToEdition(
        e,
        (secs.data as unknown as SectionRow[]).filter((s) => s.edition_id === e.id),
        (stories.data as unknown as StoryRow[]).filter((s) => s.edition_id === e.id),
        mediaUrl,
      ),
    ),
  );
}

export const getAllEditions = cache(async (): Promise<Edition[]> => {
  const list = useDatabase() ? await loadEditionsFrom(createSupabasePublicClient()) : [...seedEditions];
  return list.sort((a, b) => editionOrder(b) - editionOrder(a));
});

export const getEditionBySlug = cache(async (slug: string): Promise<Edition | null> => {
  return (await getAllEditions()).find((e) => e.slug === slug) ?? null;
});

/** Latest edition, preferring published ones, falling back to the newest draft (seed mode only has drafts). */
export const getCurrentEdition = cache(async (): Promise<Edition | null> => {
  const all = await getAllEditions();
  return all.find((e) => e.status === "published") ?? all[0] ?? null;
});

export async function getAdjacentEditions(slug: string) {
  const all = await getAllEditions(); // newest first
  const i = all.findIndex((e) => e.slug === slug);
  return {
    newer: i > 0 ? all[i - 1] : null,
    older: i >= 0 && i < all.length - 1 ? all[i + 1] : null,
  };
}
