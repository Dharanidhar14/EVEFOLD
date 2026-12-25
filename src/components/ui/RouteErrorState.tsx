"use client";

import Link from "next/link";
import { EditorialEyebrow } from "./EditorialEyebrow";
import { StationeryCard } from "./StationeryCard";

export interface RouteErrorStateProps {
  eyebrow?: string;
  title?: string;
  message?: string;
  reset: () => void;
  homeHref?: string;
}

export function RouteErrorState({
  eyebrow = "Temporarily unavailable",
  title = "We could not open this page",
  message = "Something interrupted this winter stationery view. You can try loading it again or return home.",
  reset,
  homeHref = "/",
}: RouteErrorStateProps) {
  return (
    <StationeryCard
      narrow
      className="status-state-card"
      aria-labelledby="route-error-heading"
    >
      <EditorialEyebrow items={[eyebrow]} />
      <h1
        id="route-error-heading"
        className="display-title display-title--section status-state-title"
      >
        {title}
      </h1>
      <p className="status-state-message" role="alert">
        {message}
      </p>
      <div className="status-actions">
        <button
          type="button"
          className="ui-button ui-button--primary"
          onClick={reset}
        >
          Try again
        </button>
        <Link
          href={homeHref}
          prefetch={false}
          className="ui-button ui-button--secondary"
        >
          Return home
        </Link>
      </div>
    </StationeryCard>
  );
}
