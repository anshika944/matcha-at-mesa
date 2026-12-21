import { z } from "zod";

/** Story-level status (matches newsletter_stories.editorial_status). */
export const contentStatusSchema = z.enum([
  "draft",
  "awaiting_review",
  "changes_requested",
  "approved",
  "rejected",
  "published",
]);

/** Edition-level status (matches newsletter_editions.status). */
export const editionStatusSchema = z.enum([
  "draft",
  "collecting",
  "awaiting_admin_input",
  "content_ready",
  "draft_generated",
  "awaiting_admin_approval",
  "changes_requested",
  "approved",
  "published",
  "archived",
]);

export const sectionKeySchema = z.enum(["news", "inside", "students", "mentors"]);

const url = z.string().url();
/** Local path (/assets/...) or absolute URL (Supabase Storage). */
const imageSrc = z.string().min(1);

export const imageSchema = z.object({
  src: imageSrc,
  alt: z.string(),
  credit: z.string().nullable().default(null),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export const statSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
});

const storyBase = {
  id: z.string().min(1),
  status: contentStatusSchema.default("draft"),
};

/** Mesa in the News */
export const newsStorySchema = z.object({
  ...storyBase,
  headline: z.string().min(1),
  summary: z.string().nullable(),
  image: imageSchema.nullable(),
  source: z.string().nullable(),
  /** Display date, e.g. "Oct 2026". Free text so partial dates are allowed. */
  dateLabel: z.string().nullable(),
  url: url.nullable(),
  /** Call-to-action text, e.g. "See Mesa's LinkedIn post". */
  linkLabel: z.string().nullable().default(null),
  category: z.string().nullable().default(null),
});

export const newsSectionSchema = z.object({
  featured: newsStorySchema.nullable(),
  items: z.array(newsStorySchema),
});

/** Inside Mesa */
export const insideUpdateSchema = z.object({
  ...storyBase,
  category: z.string().min(1),
  /** lucide icon name, resolved in the UI against an allow-list. */
  icon: z.string().nullable().default(null),
  title: z.string().min(1),
  description: z.string().nullable(),
  image: imageSchema.nullable().default(null),
  url: url.nullable().default(null),
  dateLabel: z.string().nullable().default(null),
});

export const insideSectionSchema = z.object({
  featured: insideUpdateSchema.nullable(),
  updates: z.array(insideUpdateSchema),
  stats: z.array(statSchema),
  gallery: z.array(imageSchema).default([]),
});

/** Student Spotlight */
export const projectSchema = z.object({
  id: z.string().min(1),
  platform: z.string().nullable(),
  title: z.string().min(1),
  description: z.string().nullable(),
  dateLabel: z.string().nullable(),
  tags: z.array(z.string()),
  url: url.nullable(),
  linkLabel: z.string().default("View"),
});

export const studentSchema = z.object({
  ...storyBase,
  name: z.string().min(1),
  cohort: z.string().nullable(),
  photo: imageSchema.nullable(),
  summary: z.string().nullable(),
  stats: z.array(statSchema),
  highlights: z.array(z.string()),
  /** null = not yet provided; the UI shows an editable placeholder. */
  mentorWhoHelped: z.string().nullable(),
  portfolioUrl: url.nullable(),
  portfolioLabel: z.string().nullable().default(null),
  projects: z.array(projectSchema),
});

export const studentSectionSchema = z.object({
  heading: z.string().nullable().default(null),
  students: z.array(studentSchema),
});

/** Mentor Spotlight */
export const mentorSchema = z.object({
  ...storyBase,
  name: z.string().min(1),
  role: z.string().nullable(),
  organisation: z.string().nullable(),
  mentorSince: z.string().nullable(),
  photo: imageSchema.nullable(),
  quote: z.string().nullable(),
  contributions: z.array(z.object({ label: z.string(), value: z.string() })),
  studentFeedback: z.array(z.string().nullable()),
  sessionsConducted: z.number().int().nonnegative().nullable().default(null),
  linkedinUrl: url.nullable().default(null),
});

export const mentorSectionSchema = z.object({
  mentors: z.array(mentorSchema),
});

/** A full monthly edition. */
export const editionSchema = z.object({
  id: z.string().min(1),
  /** URL slug, e.g. "december-2026" → /newsletter/december-2026 */
  slug: z.string().regex(/^[a-z]+-\d{4}$/),
  month: z.number().int().min(1).max(12),
  year: z.number().int().min(2024).max(2100),
  title: z.string().min(1),
  tagline: z.string().nullable(),
  intro: z.string().nullable(),
  status: editionStatusSchema,
  heroImage: imageSchema.nullable(),
  thumbnailUrl: z.string().nullable(),
  pdfUrl: z.string().nullable(),
  createdAt: z.string().nullable(), // not exposed to the public (column-level grant)
  approvedAt: z.string().nullable(),
  publishedAt: z.string().nullable(),
  sections: z.object({
    news: newsSectionSchema,
    inside: insideSectionSchema,
    students: studentSectionSchema,
    mentors: mentorSectionSchema,
  }),
});

export type ContentStatus = z.infer<typeof contentStatusSchema>;
export type EditionStatus = z.infer<typeof editionStatusSchema>;
export type SectionKey = z.infer<typeof sectionKeySchema>;
export type NewsletterImage = z.infer<typeof imageSchema>;
export type Stat = z.infer<typeof statSchema>;
export type NewsStory = z.infer<typeof newsStorySchema>;
export type InsideUpdate = z.infer<typeof insideUpdateSchema>;
export type Project = z.infer<typeof projectSchema>;
export type Student = z.infer<typeof studentSchema>;
export type Mentor = z.infer<typeof mentorSchema>;
export type Edition = z.infer<typeof editionSchema>;
