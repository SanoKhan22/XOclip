"use client";

import { cn } from "@/lib/utils";
import type { ComponentProps, ReactNode } from "react";

// Shared surfaces for the dashboard. Every one reads its size and colour from the tokens in globals.css,
// so a change to docs/DESIGN.md lands here without a component edit.

/** A white panel with the single hairline border that carries depth in this product. */
export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("card-surface", className)} {...props} />;
}

/** The heading row inside a card: a title, an optional count, and optional actions on the right. */
export function CardHeading({ title, count, children }: { title: string; count?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
      <h2 className="type-heading flex items-center gap-2">
        {title}
        {count !== undefined && <span className="type-micro tnum rounded-full bg-surface px-2 py-0.5 text-secondary">{count}</span>}
      </h2>
      {children}
    </div>
  );
}

/** A labelled form field. The label is always visible; a placeholder never replaces it. */
export function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label className="type-small font-semibold" htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <p className="type-small text-secondary">{hint}</p>}
    </div>
  );
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn("h-10 w-full rounded-sm border border-line-strong bg-white px-3 text-body outline-none placeholder:text-faint focus:border-orange disabled:bg-surface disabled:text-faint", className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={cn("min-h-24 w-full rounded-sm border border-line-strong bg-white px-3 py-2 text-body outline-none placeholder:text-faint focus:border-orange disabled:bg-surface", className)} {...props} />;
}

/** A status pill. Always a dot plus a word, so the state survives without colour. */
export function Badge({ tone = "quiet", children }: { tone?: "quiet" | "good" | "bad" | "live" | "accent"; children: ReactNode }) {
  const colour = {
    quiet: "var(--secondary)", good: "var(--good)", bad: "var(--bad)", live: "var(--live)", accent: "var(--orange-hover)",
  }[tone];
  return (
    <span className="type-micro inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-2 py-0.5" style={{ color: colour }}>
      <span aria-hidden="true" className="size-1.5 rounded-full" style={{ background: colour }} />
      {children}
    </span>
  );
}

/** An empty screen says what would appear here and offers the one control that starts it. */
export function EmptyState({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-2 rounded-md border border-dashed border-line-strong bg-surface px-6 py-10 text-center">
      <p className="type-heading">{title}</p>
      <p className="type-small max-w-[46ch] text-secondary">{body}</p>
      {children && <div className="mt-2">{children}</div>}
    </div>
  );
}

/** A placeholder in the shape of the thing that is loading, never a bare spinner. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("animate-pulse rounded-sm bg-surface", className)} />;
}
