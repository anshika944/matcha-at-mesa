import { Badge } from "@/components/ui/badge";
import type { Edition } from "@/types/newsletter";
import { AnimatedStat } from "../animated-stat";
import { Gallery } from "../gallery";
import { LightboxImage } from "../lightbox-image";
import { Reveal } from "../reveal";
import { EmptyState, SectionShell } from "../section-shell";
import { UpdateCard } from "./update-card";

export function InsideSection({ data }: { data: Edition["sections"]["inside"] }) {
  const { featured, updates, stats, gallery } = data;
  const empty = !featured && updates.length === 0 && stats.length === 0 && gallery.length === 0;
  return (
    <SectionShell sectionKey="inside" theme="mint">
      {empty && <EmptyState>No campus updates have been added to this edition yet.</EmptyState>}
      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        {featured && (
          <Reveal>
            <article className="relative isolate flex min-h-[22rem] flex-col justify-end overflow-hidden rounded-[2rem] bg-deep-teal text-white lg:h-full">
              {featured.image && <LightboxImage image={featured.image} sizes="(min-width:1024px) 60vw, 100vw" />}
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-deep-teal via-deep-teal/55 to-transparent" />
              <div className="pointer-events-none relative p-6 sm:p-9">
                <Badge variant="green">{featured.category}</Badge>
                <h3 className="mt-4 max-w-xl font-display text-3xl leading-[1.1] sm:text-4xl">{featured.title}</h3>
                {featured.description && <p className="mt-3 max-w-lg text-sm leading-relaxed text-white/80">{featured.description}</p>}
              </div>
            </article>
          </Reveal>
        )}
        <div className="flex flex-col gap-4 lg:h-full [&>div]:flex-1">
          {updates.map((u, i) => (
            <Reveal key={u.id} delay={i * 0.08}>
              <UpdateCard update={u} />
            </Reveal>
          ))}
        </div>
      </div>

      {gallery.length > 0 && <Gallery images={gallery} />}

      {stats.length > 0 && (
        <Reveal>
          <dl className="mt-6 grid gap-px overflow-hidden rounded-[2rem] bg-deep-teal/20 sm:grid-cols-3">
            {stats.map((s) => (
              <div key={s.label} className="flex flex-col bg-deep-teal px-7 py-8 text-white">
                <dt className="order-2 mt-2 text-sm text-white/70">{s.label}</dt>
                <dd className="font-display text-5xl leading-none text-bright-green"><AnimatedStat value={s.value} /></dd>
              </div>
            ))}
          </dl>
        </Reveal>
      )}
    </SectionShell>
  );
}
