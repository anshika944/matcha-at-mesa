"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowUpRight, ChevronRight, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { renderIcon } from "@/lib/newsletter/icons";
import type { InsideUpdate } from "@/types/newsletter";

/** Update row that opens an expanded detail view. */
export function UpdateCard({ update: u }: { update: InsideUpdate }) {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  const trigger = useRef<HTMLButtonElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const t = trigger.current;
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
      t?.focus();
    };
  }, [open]);

  return (
    <>
      <button ref={trigger} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className="group flex h-full w-full items-center gap-4 rounded-3xl bg-white p-5 text-left ring-1 ring-border-mint transition hover:-translate-y-0.5 hover:shadow-lg hover:shadow-deep-teal/10 active:translate-y-0">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-deep-forest text-bright-green transition-transform group-hover:scale-110">{renderIcon(u.icon, "size-5")}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-tangerine">{u.category}</span>
          <span className="mt-1 block font-display text-xl leading-snug text-deep-teal">{u.title}</span>
          {u.description && <span className="mt-1 block text-sm text-muted-teal">{u.description}</span>}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-teal transition-transform group-hover:translate-x-1" />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div role="dialog" aria-modal="true" aria-label={u.title} className="fixed inset-0 z-[100] flex items-end justify-center bg-midnight/70 p-4 backdrop-blur-sm sm:items-center" initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} onClick={() => setOpen(false)}>
            <motion.div className="relative w-full max-w-lg rounded-[2rem] bg-deep-teal p-7 text-white shadow-2xl ring-1 ring-white/10 sm:p-9" initial={reduce ? false : { opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={reduce ? undefined : { opacity: 0, y: 16, scale: 0.98 }} transition={{ type: "spring", stiffness: 380, damping: 32 }} onClick={(e) => e.stopPropagation()}>
              <button ref={closeBtn} type="button" aria-label="Close" onClick={() => setOpen(false)} className="absolute right-4 top-4 flex size-9 items-center justify-center rounded-full bg-white/10 hover:bg-white/20"><X className="size-4" /></button>
              <span className="flex size-12 items-center justify-center rounded-2xl bg-deep-forest text-bright-green">{renderIcon(u.icon, "size-5")}</span>
              <div className="mt-5 flex flex-wrap items-center gap-2">
                <Badge variant="green">{u.category}</Badge>
                {u.dateLabel && <Badge variant="outlineDark">{u.dateLabel}</Badge>}
              </div>
              <h4 className="mt-4 font-display text-3xl leading-tight">{u.title}</h4>
              {u.description && <p className="mt-3 text-base leading-relaxed text-white/80">{u.description}</p>}
              {u.url && (
                <Button asChild className="mt-7">
                  <a href={u.url} target="_blank" rel="noopener noreferrer">Open source <ArrowUpRight /></a>
                </Button>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
