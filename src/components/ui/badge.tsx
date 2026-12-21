import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em]",
  {
    variants: {
      variant: {
        mint: "bg-mint text-deep-forest",
        green: "bg-bright-green/15 text-bright-green ring-1 ring-bright-green/30",
        tangerine: "bg-tangerine-glow/15 text-tangerine-glow ring-1 ring-tangerine-glow/40",
        outline: "border border-border-mint text-muted-teal",
        outlineDark: "border border-white/20 text-white/80",
      },
    },
    defaultVariants: { variant: "mint" },
  },
);

export function Badge({ className, variant, ...props }: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
