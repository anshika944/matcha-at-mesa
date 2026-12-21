import type { SectionKey } from "@/types/newsletter";

/** The four permanent segments. Identical in every edition. */
export const SECTIONS: {
  key: SectionKey;
  number: string;
  /** Two-tone heading: [muted lead, accent tail]. */
  heading: [string, string];
  title: string;
  blurb: string;
}[] = [
  { key: "news", number: "01", heading: ["Mesa in the ", "news"], title: "Mesa in the News", blurb: "Funding, media and recognition from outside Mesa." },
  { key: "inside", number: "02", heading: ["Inside ", "Mesa"], title: "Inside Mesa", blurb: "Programmes, events and what is happening on campus." },
  { key: "students", number: "03", heading: ["Student ", "Spotlight"], title: "Student Spotlight", blurb: "Ventures, projects and wins from our students." },
  { key: "mentors", number: "04", heading: ["Mentor ", "Spotlight"], title: "Mentor Spotlight", blurb: "The mentors who show up for our students." },
];

export function sectionAnchor(key: SectionKey) {
  return `section-${key}`;
}
