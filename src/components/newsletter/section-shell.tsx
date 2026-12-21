import { SECTIONS, sectionAnchor } from "@/lib/newsletter/sections";
import type { SectionKey } from "@/types/newsletter";
import { cn } from "@/lib/utils";
import { Reveal } from "./reveal";
import { AnimatedStat } from "./animated-stat";

export type Theme = "dark" | "mint" | "white";

const THEME: Record<Theme, string> = {
  dark: "bg-deep-forest text-white",
  mint: "bg-mint text-midnight",
  white: "bg-white text-midnight",
};

/** Shared frame for the four permanent segments: anchor, theme, numbered two-tone heading. */
export function SectionShell({ sectionKey, theme, heading, aside, children }: { sectionKey: SectionKey; theme: Theme; heading?: [string, string]; aside?: React.ReactNode; children: React.ReactNode }) {
  const meta = SECTIONS.find((s) => s.key === sectionKey)!;
  const [lead, tail] = heading ?? meta.heading;
  const dark = theme === "dark";
  return (
    <section id={sectionAnchor(sectionKey)} aria-labelledby={`${sectionAnchor(sectionKey)}-h`} className={cn("py-12 sm:py-16", THEME[theme])}>
      <div className="mx-auto max-w-[86rem] px-5 sm:px-8">
        <Reveal>
          <div className={cn("flex flex-wrap items-end justify-between gap-4 border-b pb-5", dark ? "border-white/15" : "border-border-mint")}>
            <div className="flex items-baseline gap-4">
              <span className={cn("rounded-full px-3 py-1 text-xs font-bold tracking-[0.14em]", dark ? "bg-tangerine-glow text-deep-teal" : "bg-deep-teal text-tangerine-glow")}>{meta.number}</span>
              <h2 id={`${sectionAnchor(sectionKey)}-h`} className="font-display text-3xl leading-none sm:text-5xl">
                <span className={dark ? "text-white" : "text-deep-teal"}>{lead}</span>
                <span className={cn("italic", dark ? "text-bright-green" : "text-green")}>{tail}</span>
              </h2>
            </div>
            {aside}
          </div>
        </Reveal>
        <div className="mt-8">{children}</div>
      </div>
    </section>
  );
}

export function Placeholder({ children, dark }: { children: React.ReactNode; dark?: boolean }) {
  return <span className={cn("inline-flex items-center rounded-md border border-dashed px-2 py-0.5 text-[0.85em] italic", dark ? "border-white/30 text-white/55" : "border-muted-teal/40 text-muted-teal")}>{children}</span>;
}

export function EmptyState({ children, dark }: { children: React.ReactNode; dark?: boolean }) {
  return <p className={cn("rounded-3xl border border-dashed p-10 text-center text-sm", dark ? "border-white/20 text-white/60" : "border-border-mint text-muted-teal")}>{children}</p>;
}

export function StatTile({ value, label, dark }: { value: string; label: string; dark?: boolean }) {
  return (
    <div className={cn("rounded-2xl p-5", dark ? "bg-white/[0.06] ring-1 ring-white/10" : "bg-mint ring-1 ring-border-mint")}>
      <p className={cn("font-display text-3xl leading-none sm:text-4xl", dark ? "text-bright-green" : "text-deep-forest")}><AnimatedStat value={value} />
      </p>
      <p className={cn("mt-2 text-xs leading-snug", dark ? "text-white/70" : "text-muted-teal")}>{label}</p>
    </div>
  );
}
