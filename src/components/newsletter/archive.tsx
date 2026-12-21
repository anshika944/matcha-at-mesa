import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { editionLabel } from "@/lib/newsletter/format";
import { cn } from "@/lib/utils";
import type { Edition } from "@/types/newsletter";
import { Reveal } from "./reveal";

export function EditionPager({ newer, older }: { newer: Edition | null; older: Edition | null }) {
  if (!newer && !older) return null;
  const cls = "group flex flex-1 items-center gap-4 rounded-3xl bg-white p-5 ring-1 ring-border-mint transition hover:shadow-lg hover:shadow-deep-teal/10";
  return (
    <nav aria-label="Edition navigation" className="no-print flex flex-col gap-4 sm:flex-row">
      {older ? (
        <Link href={`/newsletter/${older.slug}`} className={cls}>
          <ArrowLeft className="size-5 text-green transition-transform group-hover:-translate-x-1" />
          <span><span className="block text-xs font-semibold uppercase tracking-[0.12em] text-muted-teal">Previous edition</span><span className="font-display text-xl text-deep-teal">{editionLabel(older)}</span></span>
        </Link>
      ) : null}
      {newer ? (
        <Link href={`/newsletter/${newer.slug}`} className={cn(cls, "justify-end text-right")}>
          <span><span className="block text-xs font-semibold uppercase tracking-[0.12em] text-muted-teal">Next edition</span><span className="font-display text-xl text-deep-teal">{editionLabel(newer)}</span></span>
          <ArrowRight className="size-5 text-green transition-transform group-hover:translate-x-1" />
        </Link>
      ) : null}
    </nav>
  );
}

export function Archive({ editions, currentSlug, newer, older }: { editions: Edition[]; currentSlug: string; newer: Edition | null; older: Edition | null }) {
  const others = editions.filter((e) => e.slug !== currentSlug);
  return (
    <section id="archive" aria-labelledby="archive-h" className="bg-mint py-12 sm:py-16">
      <div className="mx-auto max-w-[86rem] px-5 sm:px-8">
        <Reveal>
          <h2 id="archive-h" className="border-b border-border-mint pb-5 font-display text-3xl sm:text-4xl">
            <span className="text-deep-teal">Previous </span><span className="italic text-green">editions</span>
          </h2>
        </Reveal>

        {others.length === 0 ? (
          <p className="mt-8 rounded-3xl border border-dashed border-border-mint p-10 text-center text-sm text-muted-teal">
            This is the first edition of Matcha at Mesa. Earlier editions will appear here as they are published.
          </p>
        ) : (
          <>
            <ul className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {others.map((e) => (
                <li key={e.id}>
                  <Link href={`/newsletter/${e.slug}`} className="group block overflow-hidden rounded-3xl bg-white ring-1 ring-border-mint transition hover:-translate-y-1 hover:shadow-lg hover:shadow-deep-teal/10">
                    <div className="relative aspect-[4/3] bg-deep-teal">
                      {e.thumbnailUrl && <Image src={e.thumbnailUrl} alt="" fill sizes="(min-width:1024px) 25vw, 50vw" className="object-cover transition-transform duration-700 group-hover:scale-105" />}
                    </div>
                    <div className="flex items-center justify-between p-5">
                      <div>
                        <p className="font-display text-2xl text-deep-teal">{editionLabel(e)}</p>
                        {e.status !== "published" && <Badge variant="outline" className="mt-2">Draft</Badge>}
                      </div>
                      <ArrowRight className="size-5 text-green transition-transform group-hover:translate-x-1" />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="mt-8"><EditionPager newer={newer} older={older} /></div>
          </>
        )}
      </div>
    </section>
  );
}
