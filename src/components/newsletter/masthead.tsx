import Image from "next/image";
import { ArrowDownRight, ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { SECTIONS, sectionAnchor } from "@/lib/newsletter/sections";
import { editionLabel } from "@/lib/newsletter/format";
import type { Edition } from "@/types/newsletter";
import { ShareButton, DownloadPdfButton } from "./edition-actions";

export function Masthead({ edition }: { edition: Edition }) {
  const featured = edition.sections.news.featured;
  const intro = edition.intro ?? edition.tagline;
  return (
    <section className="relative overflow-hidden bg-deep-teal text-white">
      <div aria-hidden className="pointer-events-none absolute -right-40 -top-40 size-[34rem] rounded-full bg-deep-forest blur-3xl" />
      <div className="relative mx-auto max-w-[86rem] px-5 pb-12 pt-10 sm:px-8 sm:pb-16 sm:pt-14">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="green">{editionLabel(edition)} edition</Badge>
          {edition.status !== "published" && <Badge variant="tangerine">Draft preview · not yet published</Badge>}
        </div>

        <div className="mt-8 grid items-end gap-12 lg:grid-cols-[1.1fr_1fr]">
          <div>
            <h1 className="font-display text-[clamp(3rem,10vw,6.5rem)] leading-[0.9] tracking-tight">
              Matcha <span className="block italic text-bright-green">at Mesa</span>
            </h1>
            {intro && <p className="mt-6 max-w-md text-lg text-white/75">{intro}</p>}
            <div className="no-print mt-8 flex flex-wrap gap-3">
              <ShareButton title={edition.title} variant="tangerine" size="md" />
              <DownloadPdfButton pdfUrl={edition.pdfUrl} variant="outlineDark" size="md" />
            </div>
          </div>

          {featured && (
            <a href={`#${sectionAnchor("news")}`} className="group block overflow-hidden rounded-[2rem] bg-deep-forest ring-1 ring-white/15">
              {featured.image && (
                <div className="relative w-full overflow-hidden" style={{ aspectRatio: featured.image.width && featured.image.height ? `${featured.image.width} / ${featured.image.height}` : "16 / 9" }}>
                  <Image src={featured.image.src} alt={featured.image.alt} fill priority sizes="(min-width:1024px) 45vw, 100vw" className="object-cover transition-transform duration-700 group-hover:scale-[1.03]" />
                </div>
              )}
              <div className="p-6 sm:p-8">
                <Badge variant="tangerine">Featured story</Badge>
                <p className="mt-4 font-display text-2xl leading-tight sm:text-3xl">{featured.headline}</p>
                <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-bright-green">
                  Read <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" />
                </span>
              </div>
            </a>
          )}
        </div>

        <nav aria-label="In this edition" className="mt-12 grid gap-px overflow-hidden rounded-3xl bg-white/15 sm:grid-cols-2 lg:grid-cols-4">
          {SECTIONS.map((s) => (
            <a key={s.key} href={`#${sectionAnchor(s.key)}`} className="group flex flex-col gap-10 bg-deep-teal p-6 transition-colors hover:bg-deep-forest">
              <div className="flex items-start justify-between">
                <span className="font-display text-sm text-tangerine-glow">{s.number}</span>
                <ArrowDownRight className="size-5 text-white/40 transition-colors group-hover:text-bright-green" />
              </div>
              <div>
                <p className="font-display text-2xl">{s.title}</p>
                <p className="mt-1 text-sm text-white/60">{s.blurb}</p>
              </div>
            </a>
          ))}
        </nav>
      </div>
    </section>
  );
}
