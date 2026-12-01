import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const variants = cva(
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors",
  {
    variants: {
      variant: {
        primary: "bg-[var(--orange)] text-[var(--ink)] hover:bg-[var(--orange-hover)]",
        secondary: "border border-[var(--line-strong)] bg-white hover:bg-[var(--surface)]",
        quiet: "text-[var(--secondary)] hover:bg-[var(--surface)] hover:text-[var(--ink)]",
      },
    },
    defaultVariants: { variant: "primary" },
  },
);

export function buttonClass(variant: "primary" | "secondary" | "quiet" = "primary", className?: string) {
  return cn(variants({ variant }), className);
}

export function Button({ className, variant = "primary", ...props }: ComponentProps<"button"> & { variant?: "primary" | "secondary" | "quiet" }) {
  return <button data-slot="button" className={buttonClass(variant, className)} {...props} />;
}
