"use client";

import { useState } from "react";
import { ArrowUpRight, ChevronDown, ExternalLink, PlayCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Project, Student } from "@/types/newsletter";
import { LightboxImage } from "../lightbox-image";
import { Placeholder, StatTile } from "../section-shell";
import { Reveal } from "../reveal";

export function StudentProfile({ student: s }: { student: Student }) {
  const [open, setOpen] = useState(false);
  return (
    <article>
      <Reveal>
        <div className="grid gap-8 md:grid-cols-[minmax(0,320px)_1fr] lg:gap-12">
          <div>
            <div className="relative aspect-[3/4] overflow-hidden rounded-[2rem] bg-deep-teal">
              {s.photo ? <LightboxImage image={s.photo} sizes="(min-width:768px) 320px, 100vw" position="object-cover object-top" /> : <div className="flex h-full items-center justify-center p-6 text-center text-sm text-white/60">Photo to be added</div>}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-deep-teal to-transparent p-6 pt-20 text-white">
                <h3 className="font-display text-3xl leading-tight">{s.name}</h3>
                {s.cohort && <Badge variant="green" className="mt-2">{s.cohort}</Badge>}
              </div>
            </div>
          </div>

          <div className="flex flex-col">
            <span aria-hidden className="font-display text-7xl leading-[0.6] text-tangerine">“</span>
            {s.summary ? <p className="font-display text-2xl leading-snug text-deep-teal sm:text-3xl">{s.summary}</p> : <Placeholder>Summary to be added</Placeholder>}

            {s.stats.length > 0 && (
              <div className="mt-8 grid grid-cols-1 gap-3 sm:grid-cols-3">
                {s.stats.map((st) => <StatTile key={st.label} {...st} />)}
              </div>
            )}

            <div className="mt-6">
              <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex items-center gap-2 text-sm font-semibold text-deep-forest hover:text-green">
                {open ? "Hide highlights" : "Read highlights"}
                <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
              </button>
              {open && (
                <div className="mt-4 space-y-2">
                  {s.highlights.map((h) => (
                    <p key={h} className="rounded-xl border border-border-mint px-4 py-3 text-sm text-deep-teal">{h}</p>
                  ))}
                  <p className="rounded-xl border border-dashed border-border-mint px-4 py-3 text-sm text-muted-teal">
                    Mentor who helped: {s.mentorWhoHelped ?? <Placeholder>to be added</Placeholder>}
                  </p>
                </div>
              )}
            </div>

            {s.portfolioUrl && (
              <Button asChild className="mt-8 self-start">
                <a href={s.portfolioUrl} target="_blank" rel="noopener noreferrer">
                  {s.portfolioLabel ?? "View portfolio"} <ExternalLink />
                </a>
              </Button>
            )}
          </div>
        </div>
      </Reveal>

      {s.projects.length > 0 && (
        <div className="mt-14">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border-mint pb-4">
            <h4 className="font-display text-3xl text-deep-teal">
              AI <span className="italic text-green">Projects</span>
            </h4>
            <p className="text-sm text-muted-teal">Applied GenAI shipped to real users</p>
          </div>
          <div className="mt-6 grid gap-5 md:grid-cols-2">
            {s.projects.map((p, i) => (
              <Reveal key={p.id} delay={i * 0.08} className="h-full">
                <ProjectCard project={p} />
              </Reveal>
            ))}
          </div>
        </div>
      )}
    </article>
  );
}

function ProjectCard({ project: p }: { project: Project }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex h-full flex-col rounded-3xl bg-deep-teal p-6 text-white transition hover:-translate-y-1 hover:shadow-xl hover:shadow-deep-teal/25">
      <div className="flex items-center justify-between text-xs font-bold uppercase tracking-[0.14em]">
        <span className="rounded-full bg-tangerine-glow px-3 py-1 text-deep-teal">{p.platform ?? "Project"}</span>
        {p.dateLabel && <span className="text-white/55">{p.dateLabel}</span>}
      </div>
      <h5 className="mt-4 font-display text-2xl leading-snug">{p.title}</h5>
      {p.description && (
        <>
          <p className={cn("mt-3 text-sm leading-relaxed text-white/75", !expanded && "line-clamp-3")}>{p.description}</p>
          <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} className="mt-1 self-start text-xs font-semibold text-bright-green hover:underline">
            {expanded ? "Show less" : "Read more"}
          </button>
        </>
      )}
      <div className="mt-auto flex items-end justify-between gap-3 pt-5">
        <ul className="flex flex-wrap gap-1.5">
          {p.tags.map((t) => (
            <li key={t} className="rounded-full border border-white/20 px-2.5 py-0.5 text-[11px] text-white/80">{t}</li>
          ))}
        </ul>
        {p.url && (
          <Button asChild size="sm" variant="primary" className="shrink-0">
            <a href={p.url} target="_blank" rel="noopener noreferrer" aria-label={`${p.linkLabel}: ${p.title}`}>
              {p.url.includes("loom.com") ? <PlayCircle /> : null}
              {p.linkLabel} <ArrowUpRight />
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}
