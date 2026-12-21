"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { X, Maximize2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { NewsletterImage } from "@/types/newsletter";

/** Image that opens full-size in a lightbox. Fills its (relatively positioned) parent. */
export function LightboxImage({
  image,
  sizes,
  className,
  priority,
  position = "object-cover",
}: {
  image: NewsletterImage;
  sizes: string;
  className?: string;
  priority?: boolean;
  position?: string;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Enlarge image: ${image.alt}`}
        className="group absolute inset-0 block cursor-zoom-in"
      >
        <Image src={image.src} alt={image.alt} fill sizes={sizes} priority={priority} className={cn(position, "transition-transform duration-700 group-hover:scale-[1.03]", className)} />
        <span className="absolute right-3 top-3 flex size-8 items-center justify-center rounded-full bg-deep-teal/70 text-white opacity-0 backdrop-blur transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <Maximize2 className="size-4" />
        </span>
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label={image.alt} className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-midnight/95 p-4" onClick={() => setOpen(false)}>
          <button type="button" aria-label="Close" className="absolute right-4 top-4 flex size-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" onClick={() => setOpen(false)}>
            <X className="size-5" />
          </button>
          <div className="relative h-[80vh] w-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
            <Image src={image.src} alt={image.alt} fill sizes="100vw" className="object-contain" />
          </div>
          <p className="mt-3 text-center text-sm text-white/70">
            {image.alt}
            {image.credit ? ` · ${image.credit}` : ""}
          </p>
        </div>
      )}
    </>
  );
}
