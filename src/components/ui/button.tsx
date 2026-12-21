import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-semibold transition-[color,background-color,transform] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bright-green disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-bright-green text-deep-teal hover:bg-green hover:text-white",
        tangerine: "bg-tangerine-glow text-deep-teal hover:bg-tangerine hover:text-white",
        outlineDark: "border border-white/25 text-white hover:bg-white/10",
        outlineLight: "border border-border-mint text-deep-teal hover:bg-mint",
        ghostDark: "text-white/80 hover:bg-white/10 hover:text-white",
      },
      size: { sm: "h-9 px-4", md: "h-11 px-6", icon: "size-10" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export interface ButtonProps extends React.ComponentProps<"button">, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({ className, variant, size, asChild, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export { buttonVariants };
