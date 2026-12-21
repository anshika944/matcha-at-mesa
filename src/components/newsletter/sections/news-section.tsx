import { ArrowUpRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Edition } from "@/types/newsletter";
import { LightboxImage } from "../lightbox-image";
import { Reveal } from "../reveal";
import { EmptyState, SectionShell } from "../section-shell";

export function NewsSection({ data }: { data: Edition["sections"]["news"] }) {
  const { featured, items } = data;
  return (
    <SectionShell sectionKey="news" theme="dark">
      {!featured && items.length === 0 && <EmptyState dark>No external coverage has been added to this edition yet.</EmptyState>}
      {featured && (
        <Reveal>
          <article>
            {featured.image && (
              <div className="relative w-full overflow-hidden rounded-[2rem] ring-1 ring-white/10" style={{ aspectRatio: featured.image.width && featured.image.height ? `${featured.image.width} / ${featured.image.height}` : "16 / 9" }}>
                <LightboxImage image={featured.image} sizes="(min-width:1280px) 1200px, 100vw" />
              </div>
            )}
            <div className="mt-10 grid gap-8 lg:grid-cols-[1.2fr_1fr] lg:gap-14">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="tangerine">Lead story</Badge>
                  {featured.category && <Badge variant="outlineDark">{featured.category}</Badge>}
                </div>
                <h3 className="mt-5 font-display text-2xl leading-[1.15] text-white sm:text-4xl">{featured.headline}</h3>
              </div>
              <div>
                {featured.summary && <p className="text-base leading-relaxed text-white/75">{featured.summary}</p>}
                <p className="mt-4 text-xs font-semibold uppercase tracking-[0.12em] text-white/50">{[featured.source, featured.dateLabel].filter(Boolean).join(" · ")}</p>
                {featured.url && (
                  <Button asChild className="mt-6">
                    <a href={featured.url} target="_blank" rel="noopener noreferrer">
                      {featured.linkLabel ?? "Read the story"} <ArrowUpRight />
                    </a>
                  </Button>
                )}
              </div>
            </div>
          </article>
        </Reveal>
      )}

      {items.length > 0 && (
        <ul className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((s, i) => {
            const body = (
              <>
                <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-[0.12em] text-tangerine-glow">
                  <span>{[s.source, s.dateLabel].filter(Boolean).join(" · ")}</span>
                  {s.url && <ArrowUpRight className="size-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />}
                </div>
                <h4 className="mt-4 font-display text-2xl leading-snug text-white">{s.headline}</h4>
                {s.summary && <p className="mt-2 text-sm text-white/70">{s.summary}</p>}
              </>
            );
            return (
              <li key={s.id}>
                <Reveal delay={i * 0.07} className="h-full">
                  {s.url ? (
                    <a href={s.url} target="_blank" rel="noopener noreferrer" className="group block h-full rounded-3xl bg-white/[0.06] p-6 ring-1 ring-white/10 transition hover:bg-white/10 hover:ring-bright-green/50">
                      {body}
                    </a>
                  ) : (
                    <div className="h-full rounded-3xl bg-white/[0.06] p-6 ring-1 ring-white/10">{body}</div>
                  )}
                </Reveal>
              </li>
            );
          })}
        </ul>
      )}
    </SectionShell>
  );
}
