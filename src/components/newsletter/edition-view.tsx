import { editionLabel } from "@/lib/newsletter/format";
import { editionOrder } from "@/lib/newsletter/format";
import { getAllEditions } from "@/services/editions";
import type { Edition } from "@/types/newsletter";
import { Archive } from "./archive";
import { Masthead } from "./masthead";
import { InsideSection } from "./sections/inside-section";
import { MentorSection } from "./sections/mentor-section";
import { NewsSection } from "./sections/news-section";
import { StudentSection } from "./sections/student-section";
import { SiteFooter } from "./site-footer";
import { SiteNav } from "./site-nav";

/** Renders any edition. Contains no December-specific content: everything comes from `edition`. */
export async function EditionView({ edition }: { edition: Edition }) {
  // A draft being previewed isn't in the public list; include it so the switcher and pager still make sense.
  const publicList = await getAllEditions();
  const all = publicList.some((e) => e.slug === edition.slug)
    ? publicList
    : [...publicList, edition].sort((a, b) => editionOrder(b) - editionOrder(a));
  const i = all.findIndex((e) => e.slug === edition.slug);
  const newer = i > 0 ? all[i - 1] : null;
  const older = i < all.length - 1 ? all[i + 1] : null;
  return (
    <>
      <SiteNav editionLabel={editionLabel(edition)} title={edition.title} pdfUrl={edition.pdfUrl} editions={all.map((e) => ({ slug: e.slug, label: editionLabel(e), current: e.slug === edition.slug, draft: e.status !== "published" }))} />
      <main>
        <Masthead edition={edition} />
        <NewsSection data={edition.sections.news} />
        <InsideSection data={edition.sections.inside} />
        <StudentSection data={edition.sections.students} />
        <MentorSection data={edition.sections.mentors} />
        <Archive editions={all} currentSlug={edition.slug} newer={newer} older={older} />
      </main>
      <SiteFooter />
    </>
  );
}
