"use client";

import { animate, useInView, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";

// "₹25 Cr+" -> prefix "₹", number 25, suffix " Cr+". Values with thousands separators are left static.
const PARTS = /^(\D*?)(\d+(?:\.\d+)?)(.*)$/;

/** Counts up once when scrolled into view. Server HTML contains the final value, so it works without JS. */
export function AnimatedStat({ value, className }: { value: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, margin: "-10% 0px" });
  const reduce = useReducedMotion();
  const [current, setCurrent] = useState<number | null>(null);

  useEffect(() => {
    const m = PARTS.exec(value);
    if (!inView || reduce || !m || /\d,\d/.test(value)) return;
    const controls = animate(0, parseFloat(m[2]), {
      duration: 1.3,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: setCurrent,
      onComplete: () => setCurrent(null), // snap back to the exact original text
    });
    return () => controls.stop();
  }, [inView, reduce, value]);

  const m = PARTS.exec(value);
  const text = current !== null && m ? `${m[1]}${current.toFixed((m[2].split(".")[1] ?? "").length)}${m[3]}` : value;
  return (
    <span ref={ref} className={className} style={{ fontVariantNumeric: "tabular-nums" }} aria-label={value}>
      <span aria-hidden>{text}</span>
    </span>
  );
}
