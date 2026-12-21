"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import { motion, useScroll, useSpring } from "framer-motion";
import { SECTIONS, sectionAnchor } from "@/lib/newsletter/sections";
import { cn } from "@/lib/utils";
import { DownloadPdfButton, ShareButton } from "./edition-actions";
import { EditionSwitcher, type EditionLink } from "./edition-switcher";
import NextLink from "next/link";

export function SiteNav({ editionLabel, title, pdfUrl, editions }: { editionLabel: string; title: string; pdfUrl: string | null; editions: EditionLink[] }) {
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const { scrollYProgress } = useScroll();
  const progress = useSpring(scrollYProgress, { stiffness: 120, damping: 30, restDelta: 0.001 });

  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(sectionAnchor(s.key))).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) setActive(visible.target.id);
      },
      { rootMargin: "-30% 0px -55% 0px", threshold: [0, 0.2, 0.5] },
    );
    els.forEach((el) => io.observe(el));
    const onScroll = () => window.scrollY < 300 && setActive(null);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      io.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  return (
    <header className="no-print sticky top-0 z-50 border-b border-white/10 bg-deep-teal/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[86rem] items-center justify-between gap-4 px-5 sm:px-8">
        <Link href="/" className="flex items-center gap-3" aria-label="Matcha at Mesa home">
          <Image src="/assets/logos/mesa-logo-white.png" alt="Mesa School of Business" width={398} height={139} className="h-8 w-auto" />
        </Link>

        <nav aria-label="Sections" className="hidden items-center gap-1 lg:flex">
          {SECTIONS.map((s) => {
            const on = active === sectionAnchor(s.key);
            return (
              <a key={s.key} href={`#${sectionAnchor(s.key)}`} aria-current={on ? "true" : undefined} className={cn("rounded-full px-4 py-2 text-sm font-medium transition-colors", on ? "bg-white/10 text-bright-green" : "text-white/70 hover:text-white")}>
                {s.title}
              </a>
            );
          })}
        </nav>

        <div className="hidden items-center gap-2 lg:flex">
          <EditionSwitcher editions={editions} />
          <ShareButton title={title} />
          <DownloadPdfButton pdfUrl={pdfUrl} />
        </div>

        <button type="button" className="flex size-10 items-center justify-center rounded-full text-white hover:bg-white/10 lg:hidden" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </div>

      {open && (
        <div className="border-t border-white/10 bg-deep-teal px-5 pb-6 pt-3 lg:hidden">
          <p className="py-2 text-xs font-semibold uppercase tracking-[0.14em] text-white/50">{editionLabel} edition</p>
          <nav aria-label="Sections" className="flex flex-col">
            {SECTIONS.map((s) => (
              <a key={s.key} href={`#${sectionAnchor(s.key)}`} onClick={() => setOpen(false)} className="flex items-center gap-4 border-b border-white/10 py-3.5 text-white">
                <span className="font-display text-sm text-tangerine-glow">{s.number}</span>
                <span className="font-display text-xl">{s.title}</span>
              </a>
            ))}
          </nav>
          <p className="mt-5 text-xs font-semibold uppercase tracking-[0.14em] text-white/50">Editions</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {editions.map((e) => (
              <NextLink key={e.slug} href={`/newsletter/${e.slug}`} onClick={() => setOpen(false)} className={cn("rounded-full border px-4 py-2 text-sm", e.current ? "border-bright-green bg-bright-green/10 text-bright-green" : "border-white/20 text-white/80")}>
                {e.label}
              </NextLink>
            ))}
          </div>
          <div className="mt-5 flex gap-2">
            <ShareButton title={title} className="flex-1" />
            <DownloadPdfButton pdfUrl={pdfUrl} className="flex-1" />
          </div>
        </div>
      )}
      <motion.div aria-hidden style={{ scaleX: progress }} className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-bright-green" />
    </header>
  );
}
