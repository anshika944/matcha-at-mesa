"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { NewsletterImage } from "@/types/newsletter";
import { Reveal } from "./reveal";

/** Responsive photo grid; opens a lightbox with previous/next (buttons, arrow keys, swipe). */
export function Gallery({ images }: { images: NewsletterImage[] }) {
  const [index, setIndex] = useState<number | null>(null);
  const [touchX, setTouchX] = useState<number | null>(null);
  const open = index !== null;
  const step = useCallback((d: number) => setIndex((i) => (i === null ? i : (i + d + images.length) % images.length)), [images.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIndex(null);
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, step]);

  if (images.length === 0) return null;
  const current = index !== null ? images[index] : null;

  return (
    <>
      <ul className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3">
        {images.map((img, i) => (
          <li key={img.src + i} className={i === 0 && images.length > 2 ? "col-span-2 row-span-2" : ""}>
            <Reveal delay={Math.min(i, 5) * 0.06} className="h-full">
              <button type="button" onClick={() => setIndex(i)} aria-label={`Open photo ${i + 1} of ${images.length}: ${img.alt}`} className="group relative block aspect-[4/3] h-full w-full cursor-zoom-in overflow-hidden rounded-3xl bg-deep-teal">
                <Image src={img.src} alt={img.alt} fill sizes="(min-width:768px) 33vw, 50vw" className="object-cover transition-transform duration-700 group-hover:scale-105" />
              </button>
            </Reveal>
          </li>
        ))}
      </ul>

      {current && (
        <div role="dialog" aria-modal="true" aria-label="Photo gallery" className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-midnight/95 p-4" onClick={() => setIndex(null)} onTouchStart={(e) => setTouchX(e.touches[0].clientX)} onTouchEnd={(e) => { if (touchX !== null) { const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); } setTouchX(null); }}>
          <button type="button" aria-label="Close gallery" className="absolute right-4 top-4 flex size-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" onClick={() => setIndex(null)}><X className="size-5" /></button>
          {images.length > 1 && (
            <>
              <button type="button" aria-label="Previous photo" className="absolute left-3 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" onClick={(e) => { e.stopPropagation(); step(-1); }}><ChevronLeft className="size-6" /></button>
              <button type="button" aria-label="Next photo" className="absolute right-3 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" onClick={(e) => { e.stopPropagation(); step(1); }}><ChevronRight className="size-6" /></button>
            </>
          )}
          <div className="relative h-[78vh] w-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
            <Image src={current.src} alt={current.alt} fill sizes="100vw" className="object-contain" />
          </div>
          <p className="mt-3 text-center text-sm text-white/70" aria-live="polite">
            {index! + 1} / {images.length} · {current.alt}{current.credit ? ` · ${current.credit}` : ""}
          </p>
        </div>
      )}
    </>
  );
}
