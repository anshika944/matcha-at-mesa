"use client";

import { useState } from "react";
import { ChevronDown, Quote } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Mentor } from "@/types/newsletter";
import { LightboxImage } from "../lightbox-image";
import { Placeholder } from "../section-shell";
import { Reveal } from "../reveal";

function initials(name: string) {
  return name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
}

export function MentorProfile({ mentor: m }: { mentor: Mentor }) {
  const [open, setOpen] = useState(true);
  const role = [m.role, m.organisation].filter(Boolean).join(", ");
  return (
    <Reveal>
      <article className="rounded-[2rem] bg-deep-teal p-6 ring-1 ring-white/10 sm:p-10">
        <div className="grid gap-8 md:grid-cols-[160px_1fr] md:gap-10">
          <div className="relative size-32 overflow-hidden rounded-3xl bg-deep-forest ring-1 ring-white/15 md:size-40">
            {m.photo ? (
              <LightboxImage image={m.photo} sizes="160px" />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1 text-center">
                <span className="font-display text-4xl text-bright-green">{initials(m.name)}</span>
                <span className="px-2 text-[10px] uppercase tracking-wider text-white/45">Photo to be added</span>
              </div>
            )}
          </div>

          <div>
            <h3 className="font-display text-4xl text-white sm:text-5xl">{m.name}</h3>
            <p className="mt-2 text-sm text-white/80">
              {m.role ? m.role : <Placeholder dark>Role to be added</Placeholder>}
              {m.organisation && <span>, {m.organisation}</span>}
              {!role && null}
            </p>
            <p className="mt-1 text-sm text-white/60">
              Mentor since: {m.mentorSince ?? <Placeholder dark>year to be added</Placeholder>}
            </p>

            <blockquote className="mt-6 flex gap-3">
              <Quote className="mt-1 size-6 shrink-0 text-tangerine-glow" />
              <p className="font-display text-2xl leading-snug text-white sm:text-3xl">
                {m.quote ?? <Placeholder dark>Why this mentor stands out, in one to three lines.</Placeholder>}
              </p>
            </blockquote>

            <ul className="mt-7 grid gap-3 sm:grid-cols-2">
              {m.contributions.map((c) => (
                <li key={c.label + c.value} className="rounded-2xl bg-white/[0.07] px-5 py-4 ring-1 ring-white/10">
                  <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-tangerine-glow">{c.label}</p>
                  <p className="mt-1 text-sm text-white">{c.value}</p>
                </li>
              ))}
              {m.sessionsConducted != null && (
                <li className="rounded-2xl bg-white/[0.07] px-5 py-4 ring-1 ring-white/10">
                  <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-tangerine-glow">Sessions conducted</p>
                  <p className="mt-1 font-display text-2xl text-bright-green">{m.sessionsConducted}</p>
                </li>
              )}
            </ul>

            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="mt-7 inline-flex items-center gap-2 text-sm font-semibold text-bright-green">
              What students say <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
            </button>
            {open && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {m.studentFeedback.length === 0 && <Placeholder dark>Student feedback to be added</Placeholder>}
                {m.studentFeedback.map((f, i) => (
                  <p key={i} className="rounded-2xl border border-white/10 px-5 py-4 text-sm text-white/80">
                    {f ?? <Placeholder dark>One line of student feedback</Placeholder>}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>
      </article>
    </Reveal>
  );
}
