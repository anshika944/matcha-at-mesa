/* eslint-disable @typescript-eslint/no-explicit-any -- jsonb payloads are untyped at the DB boundary; every result is validated by editionSchema.parse() in services/editions.ts */
// Pure mapping between the app's Edition model and the Supabase rows (no I/O, no alias imports,
// so it can be used by Next.js code and by plain `node` scripts alike).
import type { Edition, NewsletterImage } from "../validation/newsletter";

export type SectionKey = "news" | "inside" | "students" | "mentors";

export type EditionRow = {
  id: string; title: string; slug: string; month: number; year: number;
  tagline: string | null; intro: string | null; status: Edition["status"];
  cover_image: string | null; cover_alt: string | null; thumbnail_path: string | null; pdf_path: string | null;
  created_at?: string | null; approved_at?: string | null; published_at: string | null;
};
export type SectionRow = { id: string; edition_id: string; section_key: SectionKey; settings: Record<string, unknown> | null };
export type StoryRow = {
  id: string; edition_id: string; section_id: string; story_type: "news" | "update" | "student" | "mentor";
  headline: string; short_description: string | null; image_path: string | null; image_alt: string | null;
  external_url: string | null; event_date_label: string | null; display_order: number; is_featured: boolean;
  payload: Record<string, any> | null; editorial_status: "draft" | "awaiting_review" | "changes_requested" | "approved" | "rejected" | "published";
};

/** Columns the public (anon) role is allowed to read — see the column-level grants in migration 2. */
export const EDITION_COLUMNS = "id,title,slug,month,year,status,tagline,intro,cover_image,cover_alt,thumbnail_path,pdf_path,published_at";
export const SECTION_COLUMNS = "id,edition_id,section_key,settings";
export const STORY_COLUMNS = "id,edition_id,section_id,story_type,headline,short_description,image_path,image_alt,external_url,event_date_label,display_order,is_featured,payload,editorial_status";

export type ImageToPath = (src: string) => string;
export type PathToSrc = (path: string) => string;

const img = (image: NewsletterImage | null, toPath: ImageToPath) => ({
  image_path: image ? toPath(image.src) : null,
  image_alt: image ? image.alt : null,
});
const imgPayload = (image: NewsletterImage | null, prefix = "image") =>
  image ? { [`${prefix}Credit`]: image.credit, [`${prefix}Width`]: image.width, [`${prefix}Height`]: image.height } : {};
const rebuild = (path: string | null, alt: string | null, p: Record<string, any>, resolve: PathToSrc, prefix = "image"): NewsletterImage | null =>
  path
    ? { src: resolve(path), alt: alt ?? "", credit: p[`${prefix}Credit`] ?? null,
        ...(p[`${prefix}Width`] ? { width: p[`${prefix}Width`] } : {}), ...(p[`${prefix}Height`] ? { height: p[`${prefix}Height`] } : {}) }
    : null;

/* ───────────────────────── Edition → rows ───────────────────────── */
export type StoryInsert = Omit<StoryRow, "id" | "edition_id" | "section_id"> & { section_key: SectionKey; source_type: string; source_reference: string; content_origin: "imported" };

export function editionToRows(e: Edition, toPath: ImageToPath) {
  const edition = {
    title: e.title, slug: e.slug, month: e.month, year: e.year, tagline: e.tagline, intro: e.intro,
    status: e.status,
    cover_image: e.heroImage ? toPath(e.heroImage.src) : null, cover_alt: e.heroImage?.alt ?? null,
    thumbnail_path: e.thumbnailUrl ? toPath(e.thumbnailUrl) : null, pdf_path: e.pdfUrl,
  };
  const sectionSettings: Record<SectionKey, Record<string, unknown>> = {
    news: {},
    inside: { stats: e.sections.inside.stats, gallery: e.sections.inside.gallery.map((g) => ({ path: toPath(g.src), alt: g.alt, credit: g.credit })) },
    students: { heading: e.sections.students.heading },
    mentors: {},
  };
  const stories: StoryInsert[] = [];
  const base = (key: SectionKey, id: string, order: number, featured = false) => ({
    section_key: key, source_type: "seed", source_reference: `seed:${id}`, content_origin: "imported" as const,
    display_order: order, is_featured: featured,
  });

  const n = e.sections.news;
  [...(n.featured ? [{ s: n.featured, f: true }] : []), ...n.items.map((s) => ({ s, f: false }))].forEach(({ s, f }, i) =>
    stories.push({
      ...base("news", s.id, i, f), story_type: "news", headline: s.headline, short_description: s.summary,
      ...img(s.image, toPath), external_url: s.url, event_date_label: s.dateLabel, editorial_status: s.status,
      payload: { source: s.source, linkLabel: s.linkLabel, category: s.category, ...imgPayload(s.image) },
    }));

  const ins = e.sections.inside;
  [...(ins.featured ? [{ s: ins.featured, f: true }] : []), ...ins.updates.map((s) => ({ s, f: false }))].forEach(({ s, f }, i) =>
    stories.push({
      ...base("inside", s.id, i, f), story_type: "update", headline: s.title, short_description: s.description,
      ...img(s.image, toPath), external_url: s.url, event_date_label: s.dateLabel, editorial_status: s.status,
      payload: { category: s.category, icon: s.icon, ...imgPayload(s.image) },
    }));

  e.sections.students.students.forEach((s, i) =>
    stories.push({
      ...base("students", s.id, i), story_type: "student", headline: s.name, short_description: s.summary,
      ...img(s.photo, toPath), external_url: null, event_date_label: null, editorial_status: s.status,
      payload: { cohort: s.cohort, stats: s.stats, highlights: s.highlights, mentorWhoHelped: s.mentorWhoHelped,
                 portfolioUrl: s.portfolioUrl, portfolioLabel: s.portfolioLabel, projects: s.projects, ...imgPayload(s.photo, "photo") },
    }));

  e.sections.mentors.mentors.forEach((s, i) =>
    stories.push({
      ...base("mentors", s.id, i), story_type: "mentor", headline: s.name, short_description: null,
      ...img(s.photo, toPath), external_url: null, event_date_label: null, editorial_status: s.status,
      payload: { role: s.role, organisation: s.organisation, mentorSince: s.mentorSince, quote: s.quote,
                 contributions: s.contributions, studentFeedback: s.studentFeedback, sessionsConducted: s.sessionsConducted,
                 linkedinUrl: s.linkedinUrl, ...imgPayload(s.photo, "photo") },
    }));

  return { edition, sectionSettings, stories };
}

/* ───────────────────────── rows → Edition ───────────────────────── */
export function rowsToEdition(e: EditionRow, sections: SectionRow[], stories: StoryRow[], resolve: PathToSrc): Edition {
  const sec = (k: SectionKey) => sections.find((s) => s.section_key === k);
  const mine = (k: SectionKey) => {
    const id = sec(k)?.id;
    return stories.filter((s) => s.section_id === id).sort((a, b) => a.display_order - b.display_order);
  };
  const P = (s: StoryRow) => s.payload ?? {};
  const settings = (k: SectionKey) => (sec(k)?.settings ?? {}) as Record<string, any>;

  const news = mine("news").map((s) => ({
    id: s.id, status: s.editorial_status, headline: s.headline, summary: s.short_description,
    image: rebuild(s.image_path, s.image_alt, P(s), resolve), source: P(s).source ?? null, dateLabel: s.event_date_label,
    url: s.external_url, linkLabel: P(s).linkLabel ?? null, category: P(s).category ?? null, _f: s.is_featured,
  }));
  const strip = <T extends { _f: boolean }>(x: T) => { const { _f, ...rest } = x; void _f; return rest; };
  const nf = news.find((s) => s._f);

  const inside = mine("inside").map((s) => ({
    id: s.id, status: s.editorial_status, category: P(s).category || "Update", icon: P(s).icon ?? null, title: s.headline,   // drafts created in the dashboard or by the pipeline have no category yet; the schema needs one
    description: s.short_description, image: rebuild(s.image_path, s.image_alt, P(s), resolve), url: s.external_url,
    dateLabel: s.event_date_label, _f: s.is_featured,
  }));
  const inf = inside.find((s) => s._f);
  const insideSettings = settings("inside");

  return {
    id: e.id, slug: e.slug, month: e.month, year: e.year, title: e.title, tagline: e.tagline, intro: e.intro,
    status: e.status,
    heroImage: e.cover_image ? { src: resolve(e.cover_image), alt: e.cover_alt ?? "", credit: null } : null,
    thumbnailUrl: e.thumbnail_path ? resolve(e.thumbnail_path) : null,
    pdfUrl: e.pdf_path ? resolve(e.pdf_path) : null,
    createdAt: e.created_at ?? null, approvedAt: e.approved_at ?? null, publishedAt: e.published_at,
    sections: {
      news: { featured: nf ? strip(nf) : null, items: news.filter((s) => !s._f).map(strip) },
      inside: {
        featured: inf ? strip(inf) : null, updates: inside.filter((s) => !s._f).map(strip),
        stats: insideSettings.stats ?? [],
        gallery: (insideSettings.gallery ?? []).map((g: any) => ({ src: resolve(g.path), alt: g.alt ?? "", credit: g.credit ?? null })),
      },
      students: {
        heading: settings("students").heading ?? null,
        students: mine("students").map((s) => ({
          id: s.id, status: s.editorial_status, name: s.headline, cohort: P(s).cohort ?? null,
          photo: rebuild(s.image_path, s.image_alt, P(s), resolve, "photo"), summary: s.short_description,
          stats: P(s).stats ?? [], highlights: P(s).highlights ?? [], mentorWhoHelped: P(s).mentorWhoHelped ?? null,
          portfolioUrl: P(s).portfolioUrl ?? null, portfolioLabel: P(s).portfolioLabel ?? null, projects: P(s).projects ?? [],
        })),
      },
      mentors: {
        mentors: mine("mentors").map((s) => ({
          id: s.id, status: s.editorial_status, name: s.headline, role: P(s).role ?? null, organisation: P(s).organisation ?? null,
          mentorSince: P(s).mentorSince ?? null, photo: rebuild(s.image_path, s.image_alt, P(s), resolve, "photo"),
          quote: P(s).quote ?? null, contributions: P(s).contributions ?? [], studentFeedback: P(s).studentFeedback ?? [],
          sessionsConducted: P(s).sessionsConducted ?? null, linkedinUrl: P(s).linkedinUrl ?? null,
        })),
      },
    },
  };
}
