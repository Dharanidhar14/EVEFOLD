import type { ReactNode } from "react";

export interface StationeryCardProps {
  children: ReactNode;
  narrow?: boolean;
  className?: string;
  "aria-labelledby"?: string;
}

export function StationeryCard({
  children,
  narrow = false,
  className,
  "aria-labelledby": ariaLabelledBy,
}: StationeryCardProps) {
  const classes = [
    "stationery-card",
    narrow ? "stationery-card--narrow" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section className={classes} aria-labelledby={ariaLabelledBy}>
      {children}
    </section>
  );
}
