"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, History } from "lucide-react";
import { cn } from "@/lib/utils";

export type EditionLink = { slug: string; label: string; current: boolean; draft: boolean };

/** Dropdown listing every edition; each entry navigates to /newsletter/[slug]. */
export function EditionSwitcher({ editions }: { editions: EditionLink[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = editions.find((e) => e.current);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" className="inline-flex h-9 items-center gap-2 rounded-full border border-white/25 px-4 text-sm font-semibold text-white hover:bg-white/10">
        <History className="size-4" />
        {current?.label ?? "Editions"}
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-12 z-50 w-64 overflow-hidden rounded-2xl bg-white p-2 text-midnight shadow-2xl ring-1 ring-border-mint">
          <p className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-[0.14em] text-muted-teal">All editions</p>
          {editions.map((e) => (
            <Link key={e.slug} role="menuitem" href={`/newsletter/${e.slug}`} onClick={() => setOpen(false)} className={cn("flex items-center justify-between rounded-xl px-3 py-2.5 text-sm hover:bg-mint", e.current && "bg-mint font-semibold")}>
              <span className="font-display text-base">{e.label}{e.draft && <span className="ml-2 text-[10px] font-sans uppercase tracking-wider text-muted-teal">draft</span>}</span>
              {e.current && <Check className="size-4 text-green" />}
            </Link>
          ))}
          <a role="menuitem" href="#archive" onClick={() => setOpen(false)} className="mt-1 block rounded-xl border-t border-border-mint px-3 py-2.5 text-sm font-semibold text-green hover:bg-mint">
            Browse previous editions ↓
          </a>
        </div>
      )}
    </div>
  );
}
